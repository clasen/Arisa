import type { ArisaError } from "../types.js";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";
import { arisaIpcSocketFile, arisaPackageDir } from "../../platform/paths.js";
import { daemonConfigDefaults } from "../config/config-defaults.js";
import { createToolOutputParser } from "./tool-process-output.js";

const execFileAsync = promisify(execFile);
const mebibyte = 1024 * 1024;

export function toolProcessEnv() {
  return { ...process.env, ARISA_PACKAGE_DIR: arisaPackageDir, ARISA_IPC_SOCKET: arisaIpcSocketFile };
}

export function toolProcessInvocation(args: string[], execution: { maxHeapMb: number } | null, pollIntervalMs: number) {
  const env: NodeJS.ProcessEnv = toolProcessEnv();
  const runtimeArgs: string[] = [];
  if (execution && process.versions.bun) {
    runtimeArgs.push("--preload", fileURLToPath(new URL("./bun-tool-heap.js", import.meta.url)));
    env.ARISA_TOOL_HEAP_MB = String(execution.maxHeapMb);
    env.ARISA_TOOL_HEAP_POLL_MS = String(pollIntervalMs);
  } else if (execution) {
    runtimeArgs.push(`--max-old-space-size=${execution.maxHeapMb}`);
  }
  return { ...isolatedToolProcessInvocation([...runtimeArgs, ...args], execution), env };
}

export function isolatedToolProcessInvocation(nodeArgs: string[], execution: Record<string, any> | null, {
  platform = process.platform,
  systemdAvailable = existsSync("/run/systemd/system"),
  oomAdjustAvailable = existsSync("/usr/bin/choom")
}: { platform?: NodeJS.Platform; systemdAvailable?: boolean; oomAdjustAvailable?: boolean } = {}) {
  if (!execution?.maxMemoryMb || platform !== "linux" || !systemdAvailable) {
    return { command: process.execPath, args: nodeArgs, isolated: false };
  }
  const memoryHighPercent = Number.isSafeInteger(execution.memoryHighPercent)
    ? execution.memoryHighPercent
    : 85;
  const memoryHighMb = Math.max(1, Math.floor(execution.maxMemoryMb * memoryHighPercent / 100));
  const swapMaxMb = Number.isSafeInteger(execution.swapMaxMb) ? execution.swapMaxMb : 128;
  return {
    command: "systemd-run",
    args: [
      "--scope",
      "--quiet",
      "--collect",
      "--slice=arisa-tools.slice",
      "-p", `MemoryHigh=${memoryHighMb}M`,
      "-p", `MemoryMax=${execution.maxMemoryMb}M`,
      "-p", `MemorySwapMax=${swapMaxMb}M`,
      "--",
      ...(oomAdjustAvailable ? ["choom", "-n", "500", "--"] : []),
      process.execPath,
      ...nodeArgs
    ],
    isolated: true
  };
}

function terminateToolProcess(child: ChildProcess, signal: NodeJS.Signals) {
  if (process.platform !== "win32" && Number.isInteger(child.pid)) {
    try {
      process.kill(-child.pid!, signal);
      return;
    } catch {}
  }
  child.kill(signal);
}

async function readProcessRssBytes(pid: number) {
  if (process.platform === "linux") {
    const status = await readFile(`/proc/${pid}/status`, "utf8");
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status);
    return match ? Number(match[1]) * 1024 : 0;
  }
  const { stdout } = await execFileAsync("ps", ["-o", "rss=", "-p", String(pid)]);
  return Number(stdout.trim()) * 1024;
}

// Enforces maxRssMb on the tool process itself. Runtimes without a V8 heap flag
// (Bun) and hosts without cgroups otherwise have no per-tool memory limit.
function watchToolMemory(child: ChildProcess, { maxRssMb, pollIntervalMs, label, onFailure }: { maxRssMb: number | null | undefined; pollIntervalMs: number; label: string; onFailure: (error: Error) => void }) {
  if (!maxRssMb || process.platform === "win32" || !Number.isInteger(child.pid)) return () => {};
  let sampling = false;
  const timer = setInterval(async () => {
    if (sampling) return;
    sampling = true;
    try {
      const rssBytes = await readProcessRssBytes(child.pid!);
      if (rssBytes > maxRssMb * mebibyte) {
        clearInterval(timer);
        const error: ArisaError = new Error(`${label} exceeded its ${maxRssMb} MiB memory limit (RSS ${Math.ceil(rssBytes / mebibyte)} MiB)`);
        error.code = "TOOL_PROCESS_MEMORY_LIMIT";
        onFailure(error);
      }
    } catch (cause) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      clearInterval(timer);
      const error: ArisaError = new Error(`${label} memory watchdog could not read RSS: ${(cause as Error).message}`);
      error.code = "TOOL_PROCESS_MEMORY_WATCH";
      onFailure(error);
    } finally {
      sampling = false;
    }
  }, pollIntervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

function waitForToolProcess(child: ChildProcess, { timeoutMs, killGraceMs, label, maxRssMb, memoryPollIntervalMs }: {
  timeoutMs: number;
  killGraceMs: number;
  label: string;
  maxRssMb: number | null | undefined;
  memoryPollIntervalMs: number;
}) {
  return new Promise<number | null>((resolve, reject) => {
    let timedOut = false;
    let memoryError: unknown = null;
    let forceTimer: NodeJS.Timeout | undefined;
    const stop = () => {
      terminateToolProcess(child, "SIGTERM");
      forceTimer = setTimeout(() => terminateToolProcess(child, "SIGKILL"), killGraceMs);
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const stopWatching = watchToolMemory(child, {
      maxRssMb,
      pollIntervalMs: memoryPollIntervalMs,
      label,
      onFailure: (error: unknown) => {
        memoryError = error;
        clearTimeout(timeout);
        stop();
      }
    });

    const finish = <T>(callback: (value: T) => void, value: T) => {
      clearTimeout(timeout);
      clearTimeout(forceTimer);
      stopWatching();
      callback(value);
    };

    child.once("error", (error) => finish(reject, error));
    child.once("close", (code) => {
      if (memoryError) {
        finish(reject, memoryError);
        return;
      }
      if (!timedOut) {
        finish(resolve, code);
        return;
      }
      const error: ArisaError = new Error(`${label} timed out after ${timeoutMs}ms`);
      error.code = "TOOL_PROCESS_TIMEOUT";
      finish(reject, error);
    });
  });
}

export async function runToolHelpProcess(command: string, args: string[], {
  timeoutMs,
  killGraceMs,
  label,
  maxRssMb,
  memoryPollIntervalMs,
  maxOutputBytes = daemonConfigDefaults.ipcFrameBytes,
  ...options
}: {
  timeoutMs: number;
  killGraceMs: number;
  label: string;
  maxRssMb?: number | null;
  memoryPollIntervalMs: number;
  maxOutputBytes?: number;
} & import("node:child_process").SpawnOptions) {
  const child = spawn(command, args, {
    detached: process.platform !== "win32",
    ...options,
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stdout = "";
  let stderr = "";
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let outputBytes = 0;
  let outputError: ArisaError | null = null;
  let forceTimer: NodeJS.Timeout | undefined;
  const append = (current: string, chunk: Buffer, decoder: StringDecoder) => {
    if (outputError) return current;
    outputBytes += chunk.length;
    if (outputBytes > maxOutputBytes) {
      outputError = new Error(`${label} output exceeds ${maxOutputBytes} bytes`);
      outputError.code = "TOOL_OUTPUT_LIMIT";
      terminateToolProcess(child, "SIGTERM");
      forceTimer = setTimeout(() => terminateToolProcess(child, "SIGKILL"), killGraceMs);
      forceTimer.unref?.();
      return current;
    }
    return current + decoder.write(chunk);
  };
  child.stdout.on("data", (chunk) => { stdout = append(stdout, chunk, stdoutDecoder); });
  child.stderr.on("data", (chunk) => { stderr = append(stderr, chunk, stderrDecoder); });
  const code = await waitForToolProcess(child, { timeoutMs, killGraceMs, label, maxRssMb, memoryPollIntervalMs });
  clearTimeout(forceTimer);
  if (outputError) throw outputError;
  return { code, stdout: stdout + stdoutDecoder.end(), stderr: stderr + stderrDecoder.end() };
}

export async function runToolProcess(command: string, args: string[], {
  onEvent,
  maxFrameBytes,
  maxOutputBytes,
  parserName,
  timeoutMs,
  killGraceMs,
  label,
  maxRssMb,
  memoryPollIntervalMs,
  ...options
}: {
  onEvent?: ((event: Record<string, any>) => void) | null;
  maxFrameBytes: number;
  maxOutputBytes?: number;
  parserName?: string;
  timeoutMs: number;
  killGraceMs: number;
  label: string;
  maxRssMb?: number | null;
  memoryPollIntervalMs: number;
} & import("node:child_process").SpawnOptions) {
  const child = spawn(command, args, {
    detached: process.platform !== "win32",
    ...options,
    stdio: ["ignore", "pipe", "pipe"]
  });
  const parser = createToolOutputParser(parserName || path.basename(args[0] || command), { onEvent, maxFrameBytes, maxOutputBytes });
  const stderrChunks = [];
  let stderrBytes = 0;
  let stdoutError = null;
  let outputForceTimer: NodeJS.Timeout | undefined;
  const stdoutTask = (async () => {
    try {
      for await (const chunk of child.stdout) await parser.push(chunk);
      return parser.finish();
    } catch (error) {
      stdoutError = error;
      terminateToolProcess(child, "SIGTERM");
      outputForceTimer = setTimeout(() => terminateToolProcess(child, "SIGKILL"), killGraceMs);
      outputForceTimer.unref?.();
      return null;
    }
  })();
  const stderrTask = (async () => {
    for await (const chunk of child.stderr) {
      if (stderrBytes >= maxFrameBytes) continue;
      const accepted = chunk.subarray(0, maxFrameBytes - stderrBytes);
      stderrChunks.push(accepted);
      stderrBytes += accepted.length;
    }
    return Buffer.concat(stderrChunks).toString("utf8");
  })();
  child.stdout.resume();
  child.stderr.resume();
  let code;
  try {
    code = await waitForToolProcess(child, { timeoutMs, killGraceMs, label, maxRssMb, memoryPollIntervalMs });
  } catch (error) {
    await Promise.allSettled([stdoutTask, stderrTask]);
    throw error;
  }
  const [parsed, stderr] = await Promise.all([stdoutTask, stderrTask]);
  clearTimeout(outputForceTimer);
  if (stdoutError) throw stdoutError;
  return { code, parsed: parsed!, stderr };
}
