import type { ArisaError } from "../core/types.js";
import { open, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { ensureArisaHome, serviceLogFile, servicePidFile } from "../platform/paths.js";

export const serviceEntryFile = fileURLToPath(new URL("../index.js", import.meta.url));

function isProcessRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as ArisaError)?.code !== "ESRCH";
  }
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function requirePositiveTiming(value: number | undefined, name: string): asserts value is number {
  if (value == null || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Service restart requires a positive ${name}`);
  }
}

async function readPid() {
  try {
    const raw = await readFile(servicePidFile, "utf8");
    const pid = Number.parseInt(raw.trim(), 10);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export async function getServiceStatus() {
  await ensureArisaHome();
  const pid = await readPid();
  if (!pid) return { running: false as const, pid: null };
  if (!isProcessRunning(pid)) {
    await rm(servicePidFile, { force: true }).catch(() => {});
    return { running: false as const, pid: null, stalePid: pid };
  }
  return { running: true as const, pid };
}

export async function startService({ verbose = true, cliArgs = [] }: { verbose?: boolean; cliArgs?: string[] } = {}) {
  await ensureArisaHome();
  const status = await getServiceStatus();
  if (status.running) {
    return { ok: false as const, reason: "already-running", pid: status.pid };
  }

  const logHandle = await open(serviceLogFile, "a");
  const args = [serviceEntryFile, "--service-runner", ...cliArgs];
  if (!verbose) args.push("--silent");

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ["ignore", logHandle.fd, logHandle.fd],
    env: process.env
  });

  child.unref();
  await logHandle.close();
  return { ok: true as const, pid: child.pid, logFile: serviceLogFile };
}

export async function handoffServiceRestart({ verbose = true, cliArgs = [] }: { verbose?: boolean; cliArgs?: string[] } = {}, {
  ensureHome = ensureArisaHome,
  getStatus = getServiceStatus,
  openLog = open,
  spawnProcess = spawn,
  environment = process.env,
  currentPid = process.pid
}: {
  ensureHome?: typeof ensureArisaHome;
  getStatus?: typeof getServiceStatus;
  openLog?: typeof open;
  spawnProcess?: typeof spawn;
  environment?: NodeJS.ProcessEnv;
  currentPid?: number;
} = {}) {
  await ensureHome();
  const status = await getStatus();
  const supervisorPid = Number.parseInt(environment.ARISA_SUPERVISOR_PID || "", 10);
  const isActiveWorker = Number.isSafeInteger(supervisorPid) && supervisorPid === status.pid;
  if (!status.running || (status.pid !== currentPid && !isActiveWorker)) {
    throw new Error("Service restart handoff requires the active background service process");
  }
  const logHandle = await openLog(serviceLogFile, "a");
  const args = [serviceEntryFile, "restart", ...cliArgs];
  if (!verbose) args.push("--silent");

  try {
    const child = spawnProcess(process.execPath, args, {
      detached: true,
      stdio: ["ignore", logHandle.fd, logHandle.fd],
      env: environment
    });
    child.unref();
    return { ok: true as const, pid: child.pid, logFile: serviceLogFile };
  } finally {
    await logHandle.close();
  }
}

export async function stopService() {
  const status = await getServiceStatus();
  if (!status.running) {
    return { ok: false as const, reason: "not-running", pid: status.stalePid || null };
  }

  try {
    process.kill(status.pid, "SIGTERM");
  } catch (error) {
    if ((error as ArisaError)?.code === "ESRCH") {
      await rm(servicePidFile, { force: true }).catch(() => {});
      return { ok: false as const, reason: "not-running", pid: status.pid };
    }
    throw error;
  }

  return { ok: true as const, pid: status.pid };
}

export async function waitForServiceStop({
  pid,
  timeoutMs,
  pollIntervalMs,
  getStatus = getServiceStatus,
  wait = sleep
}: {
  pid: number;
  timeoutMs: number;
  pollIntervalMs: number;
  getStatus?: typeof getServiceStatus;
  wait?: typeof sleep;
}) {
  requirePositiveTiming(timeoutMs, "shutdownTimeoutMs");
  requirePositiveTiming(pollIntervalMs, "shutdownPollIntervalMs");

  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const status = await getStatus();
    if (!status.running || status.pid !== pid) return;
    await wait(pollIntervalMs);
  }

  throw new Error(`Arisa process ${pid} did not stop within ${timeoutMs}ms`);
}

export async function restartService({
  verbose = true,
  cliArgs = [],
  shutdownTimeoutMs,
  shutdownPollIntervalMs
}: {
  verbose?: boolean;
  cliArgs?: string[];
  shutdownTimeoutMs?: number;
  shutdownPollIntervalMs?: number;
} = {}, {
  stop = stopService,
  getStatus = getServiceStatus,
  start = startService,
  sleep: wait = sleep
}: {
  stop?: typeof stopService;
  getStatus?: typeof getServiceStatus;
  start?: typeof startService;
  sleep?: typeof sleep;
} = {}) {
  requirePositiveTiming(shutdownTimeoutMs, "shutdownTimeoutMs");
  requirePositiveTiming(shutdownPollIntervalMs, "shutdownPollIntervalMs");

  const stopped = await stop();
  if (!stopped.ok && stopped.reason !== "not-running") return stopped;

  if (stopped.ok) {
    await waitForServiceStop({
      pid: stopped.pid,
      timeoutMs: shutdownTimeoutMs,
      pollIntervalMs: shutdownPollIntervalMs,
      getStatus,
      wait
    });
  }

  const started = await start({ verbose, cliArgs });
  return {
    ...started,
    previousPid: stopped.ok ? stopped.pid : null,
    wasRunning: stopped.ok
  };
}

export async function unregisterServiceProcess() {
  await rm(servicePidFile, { force: true }).catch(() => {});
}

export async function registerServiceProcess() {
  await ensureArisaHome();
  await writeFile(servicePidFile, `${process.pid}\n`, "utf8");

  process.on("exit", () => {
    rm(servicePidFile, { force: true }).catch(() => {});
  });
}
