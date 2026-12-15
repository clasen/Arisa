#!/usr/bin/env node
import type { ArisaError } from "./core/types.js";

import { loadConfig } from "./core/config/config-store.js";
import { createLogger } from "./runtime/logger.js";
import { getServiceStatus, handoffServiceRestart, registerServiceProcess, restartService, serviceEntryFile, startService, stopService, unregisterServiceProcess } from "./runtime/service-manager.js";
import { createServiceSupervisor } from "./runtime/service-supervisor.js";
import { recordUnexpectedWorkerExit } from "./runtime/worker-recovery-report.js";
import { flushArisaHome } from "./runtime/flush.js";
import { readPackageVersion, showServiceLogs } from "./runtime/log-viewer.js";
import { arisaPackageDir } from "./platform/paths.js";
import { unregisterSlaveServiceProcess } from "./runtime/slave-service.js";
import { protectCoreFromOom } from "./runtime/oom-protection.js";

process.env.ARISA_PACKAGE_DIR = arisaPackageDir;

const args = process.argv.slice(2);
const cli = parseCliArgs(args);
const command = cli.flags.help ? "help" : cli.positionals[0] || "run";
const forceBootstrap = Boolean(cli.flags.bootstrap);
const verbose = !cli.flags.silent;
const serviceRunner = Boolean(cli.flags["service-runner"]);
const serviceWorker = Boolean(cli.flags["service-worker"]);
const slaveCommand = command === "slave";
const slaveServiceRunner = slaveCommand && serviceRunner;
const runtimeOverrides = toNestedOverrides(cli.nestedFlags);
const logger = createLogger({ verbose });
if (command === "run" || command === "tui" || serviceRunner || serviceWorker || slaveServiceRunner) {
  await protectCoreFromOom({ logger });
}
let activeApp: { stop: () => Promise<void>; slavePaths?: import("./runtime/slave-service.js").SlavePaths } | null = null;
let shuttingDown = false;

function parseCliArgs(rawArgs: string[]) {
  const flags: Record<string, boolean> = {};
  const nestedFlags: Record<string, string> = {};
  const positionals = [];

  for (let index = 0; index < rawArgs.length; index += 1) {
    const token = rawArgs[index];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }

    const flagName = token.slice(2);
    if (!flagName) continue;
    if (flagName.includes(".")) {
      const next = rawArgs[index + 1];
      const hasValue = typeof next === "string" && !next.startsWith("--");
      if (hasValue) {
        nestedFlags[flagName] = next;
        index += 1;
      }
      continue;
    }

    flags[flagName] = true;
  }

  return { flags, nestedFlags, positionals };
}

interface OverrideNode {
  [key: string]: string | OverrideNode;
}

function toNestedOverrides(nestedFlags: Record<string, string>) {
  const overrides: Record<string, OverrideNode> = {};
  for (const [flatKey, value] of Object.entries(nestedFlags)) {
    const parts = flatKey.split(".");
    let cursor: OverrideNode = overrides;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const key = parts[index];
      if (!cursor[key] || typeof cursor[key] !== "object") {
        cursor[key] = {};
      }
      cursor = cursor[key];
    }
    cursor[parts[parts.length - 1]] = value;
  }
  return overrides;
}

function toServiceRunnerArgs(nestedFlags: Record<string, string>) {
  const args = [];
  const serviceSafeAgentFlags = [
    "pi.provider",
    "pi.model",
    "pi.workspaceDir",
    "pi.tools",
    "pi.excludeTools",
    "pi.shellPath",
    "pi.shellTimeoutMs",
    "pi.speed"
  ];

  for (const flag of serviceSafeAgentFlags) {
    if (nestedFlags[flag]) {
      args.push(`--${flag}`, nestedFlags[flag]);
    }
  }
  return args;
}

async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await activeApp?.stop?.();
  } catch (error) {
    logger.error("app", `shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
    exitCode = exitCode || 1;
  }
  if (slaveServiceRunner) {
    const slavePaths = activeApp?.slavePaths;
    if (slavePaths) await unregisterSlaveServiceProcess(slavePaths);
  } else if (serviceRunner) {
    await unregisterServiceProcess();
  }
  process.exit(exitCode);
}

process.once("SIGTERM", () => {
  shutdown(0);
});

process.once("SIGINT", () => {
  shutdown(0);
});

async function bootstrapIfNeeded(options: { force?: boolean }) {
  const bootstrap = await import("./runtime/bootstrap.js");
  return bootstrap.bootstrapIfNeeded(options);
}

async function startRuntimeApp() {
  const { createApp } = await import("./runtime/create-app.js");
  const app = await createApp({
    logger,
    runtimeOverrides,
    requestRestart: () => handoffServiceRestart({
      verbose,
      cliArgs: toServiceRunnerArgs(cli.nestedFlags)
    })
  });
  activeApp = app;
  await app.start();
}

async function startBackgroundService() {
  const { applyRuntimeOverrides } = await import("./runtime/create-app.js");
  const persistedConfig = await loadConfig();
  applyRuntimeOverrides(persistedConfig, runtimeOverrides);
  const result = await startService({ verbose, cliArgs: toServiceRunnerArgs(cli.nestedFlags) });
  if (!result.ok) {
    console.log(`Arisa is already running in background (pid ${result.pid}).`);
    return result;
  }
  console.log(`Arisa started in background (pid ${result.pid}).`);
  console.log(`Log file: ${result.logFile}`);
  return result;
}

async function restartBackgroundService() {
  const { applyRuntimeOverrides } = await import("./runtime/create-app.js");
  const persistedConfig = await loadConfig();
  applyRuntimeOverrides(persistedConfig, runtimeOverrides);
  const result = await restartService({
    verbose,
    cliArgs: toServiceRunnerArgs(cli.nestedFlags),
    shutdownTimeoutMs: persistedConfig.service.shutdownTimeoutMs,
    shutdownPollIntervalMs: persistedConfig.service.shutdownPollIntervalMs
  });
  if (!result.ok) {
    if (result.reason === "already-running") {
      console.log(`Arisa could not be restarted because another instance is running (pid ${result.pid}).`);
      return result;
    }
    throw new Error(`Arisa could not be restarted: ${result.reason || "unknown service error"}`);
  }
  if (result.wasRunning) {
    console.log(`Arisa restarted in background (pid ${result.pid}; previous pid ${result.previousPid}).`);
  } else {
    console.log(`Arisa started in background (pid ${result.pid}); it was not running.`);
  }
  console.log(`Log file: ${result.logFile}`);
  return result;
}

async function runForeground() {
  const hasRuntimePiOverrides = Boolean(
    runtimeOverrides?.pi?.model
    || runtimeOverrides?.pi?.provider
    || runtimeOverrides?.pi?.apiKey
    || runtimeOverrides?.pi?.workspaceDir
    || runtimeOverrides?.pi?.tools
    || runtimeOverrides?.pi?.excludeTools
    || runtimeOverrides?.pi?.shellPath
    || runtimeOverrides?.pi?.shellTimeoutMs
  );
  logger.log("app", `starting${verbose ? " in verbose mode" : ""}`);
  const bootstrapResult = await bootstrapIfNeeded({ force: forceBootstrap });
  if (bootstrapResult.startInBackground) {
    await startBackgroundService();
    return;
  }
  try {
    await startRuntimeApp();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("No auth found")) {
      await activeApp?.stop?.();
      activeApp = null;
      console.log(`\n${message}\n`);
      if (hasRuntimePiOverrides) {
        console.log("Skipping automatic bootstrap because Pi runtime overrides were provided.");
        console.log("Keeping existing Telegram config. Run `arisa --bootstrap` manually if you want to update persisted auth/config.\n");
        throw error;
      }
      console.log("Reopening bootstrap so you can provide a Pi API key or switch to a provider you already authenticated with.\n");
      const retryBootstrapResult = await bootstrapIfNeeded({ force: true });
      if (retryBootstrapResult.startInBackground) {
        await startBackgroundService();
        return;
      }
      await startRuntimeApp();
      return;
    }
    throw error;
  }
}

function printHelp() {
  console.log([
    "Usage: arisa [command] [options]",
    "",
    "Commands:",
    "  run       Run Arisa in the foreground (default)",
    "  tui       Open the terminal interface",
    "  start     Start the background service",
    "  stop      Stop the background service",
    "  restart   Restart the background service",
    "  status    Show background service status",
    "  log       Show background service logs",
    "  flush     Remove Arisa state while stopped",
    "  slave     Manage a Slave host",
    "  help      Show this help",
    "",
    "Options:",
    "  --help    Show this help",
    "  --silent  Reduce runtime logging",
    "  --bootstrap  Reopen interactive setup"
  ].join("\n"));
}

async function main() {
  if (command === "help") {
    printHelp();
    return;
  }

  if (slaveCommand) {
    const { runSlaveCli } = await import("./runtime/slave-cli.js");
    const result = await runSlaveCli({
      positionals: cli.positionals.slice(1),
      flags: cli.flags,
      logger,
      entryFile: serviceEntryFile
    });
    if (result?.serviceRunner) {
      activeApp = {
        slavePaths: result.paths,
        stop: async () => result.app.stop()
      };
    }
    return;
  }

  if (serviceRunner) {
    await registerServiceProcess();
    const persistedConfig = await loadConfig();
    const workerArgs = [serviceEntryFile, "--service-worker", ...toServiceRunnerArgs(cli.nestedFlags)];
    if (!verbose) workerArgs.push("--silent");
    const supervisor = createServiceSupervisor({
      command: process.execPath,
      args: workerArgs,
      restartLimit: persistedConfig.service.workerRestartLimit,
      restartBackoffMs: persistedConfig.service.workerRestartBackoffMs,
      restartBackoffMaxMs: persistedConfig.service.workerRestartBackoffMaxMs,
      stableRuntimeMs: persistedConfig.service.workerStableRuntimeMs,
      logger,
      onUnexpectedExit: recordUnexpectedWorkerExit
    });
    activeApp = supervisor;
    await supervisor.start();
    return;
  }

  if (serviceWorker) {
    await runForeground();
    return;
  }

  if (command === "tui") {
    const { runTui } = await import("./runtime/tui.js");
    await runTui({ logger });
    return;
  }

  if (command === "start") {
    const bootstrapResult = await bootstrapIfNeeded({ force: forceBootstrap });
    if (bootstrapResult.configCreated && bootstrapResult.viaTelegram && !bootstrapResult.startInBackground) {
      console.log("Config saved. Arisa was not started in background.");
      return;
    }
    await startBackgroundService();
    return;
  }

  if (command === "stop") {
    const result = await stopService();
    if (!result.ok) {
      console.log("Arisa is not running.");
      return;
    }
    console.log(`Arisa stopped (pid ${result.pid}).`);
    return;
  }

  if (command === "restart") {
    const bootstrapResult = await bootstrapIfNeeded({ force: forceBootstrap });
    if (bootstrapResult.configCreated && bootstrapResult.viaTelegram && !bootstrapResult.startInBackground) {
      console.log("Config saved. Arisa was not started in background.");
      return;
    }
    await restartBackgroundService();
    return;
  }

  if (command === "status") {
    const status = await getServiceStatus();
    if (!status.running) {
      console.log("Arisa is not running.");
      return;
    }
    console.log(`Arisa is running in background (pid ${status.pid}).`);
    return;
  }

  if (command === "log") {
    await showServiceLogs({
      version: await readPackageVersion(),
      follow: !cli.flags["no-follow"]
    });
    return;
  }

  if (command === "flush") {
    const status = await getServiceStatus();
    if (status.running) {
      console.log(`Arisa is running (pid ${status.pid}). Stop it before flush.`);
      return;
    }
    const result = await flushArisaHome();
    console.log(`Arisa state removed: ${result.path}`);
    return;
  }

  if (command !== "run") {
    const error: ArisaError = new Error(`Unknown Arisa command: ${command}`);
    error.code = "ARISA_UNKNOWN_COMMAND";
    throw error;
  }

  await runForeground();
}

try {
  await main();
} catch (error) {
  logger.error("app", error instanceof Error ? error.message : String(error));
  await shutdown(1);
}
