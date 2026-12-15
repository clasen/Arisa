import type { ArisaConfig } from "../config/config-defaults.js";
import type { DaemonScope } from "../types.js";
import {
  daemonPaths,
  isProcessAlive,
  readJson,
  startManagedDaemon,
  stopManagedDaemon
} from "./daemon-processes.js";
import { loadDaemonPolicy } from "./daemon-policy.js";
import { enqueueDaemonJob, submitDaemonControl } from "./daemon-client.js";
import { createDaemonWorker } from "./daemon-worker.js";

export { submitDaemonControl } from "./daemon-client.js";
export { DAEMON_EVENT_TYPES, DAEMON_PROTOCOL_VERSION } from "./daemon-protocol.js";

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export function isDaemonReady(status: Record<string, any>, pid: number, policy: ArisaConfig["daemons"], now = Date.now()) {
  if (status.state !== "ready" || !isProcessAlive(pid)) return false;
  const heartbeatAt = new Date(status.heartbeatAt || 0).getTime();
  const healthAt = new Date(status.lastHealthSuccessAt || 0).getTime();
  if (!heartbeatAt || now - heartbeatAt > policy.heartbeatStaleMs) return false;
  if (!healthAt || now - healthAt > policy.healthIntervalMs + policy.healthTimeoutMs) return false;
  return true;
}

export function createDaemonRuntime({
  toolName,
  entryPath,
  scope = { type: "global" },
  startupContext = {},
  beforeStart = null,
  autoStart = true
}: {
  toolName: string;
  entryPath: string;
  scope?: DaemonScope;
  startupContext?: Record<string, any>;
  beforeStart?: (() => Promise<void>) | null;
  autoStart?: boolean;
}) {
  const paths = daemonPaths({ toolName, scope });
  const registration = { toolName, entryPath, scope: paths.scope, startupContext, autoStart };
  const worker = createDaemonWorker({ toolName, paths });

  async function start() {
    return startManagedDaemon({ ...registration, beforeStart });
  }

  async function stop() {
    await stopManagedDaemon({ toolName, scope: paths.scope });
  }

  async function waitReady({ timeoutMs }: { timeoutMs?: number } = {}) {
    const policy = await loadDaemonPolicy();
    const effectiveTimeoutMs = timeoutMs ?? policy.startupTimeoutMs;
    const startTime = Date.now();
    while (Date.now() - startTime < effectiveTimeoutMs) {
      const status = await readJson(paths.statusFile, {});
      const pid = await worker.getPid();
      if (isDaemonReady(status, pid, policy)) return status;
      if (status.state === "failed") throw new Error(status.message || `${toolName} daemon failed`);
      await sleep(policy.queuePollIntervalMs);
    }
    throw new Error(`${toolName} daemon was not ready after ${effectiveTimeoutMs}ms`);
  }

  async function ensureReady({ timeoutMs }: { timeoutMs?: number } = {}) {
    const policy = await loadDaemonPolicy();
    const status = await readJson(paths.statusFile, {});
    const pid = await worker.getPid();
    if (isDaemonReady(status, pid, policy)) return status;
    await submitDaemonControl(registration, "health", { timeoutMs: timeoutMs ?? policy.healthTimeoutMs });
    return waitReady({ timeoutMs: timeoutMs ?? policy.startupTimeoutMs });
  }

  async function submit(payload: Record<string, any>, {
    timeoutMs,
    readyTimeoutMs,
    requireReady = true,
    onEvent,
    jobId
  }: {
    timeoutMs?: number;
    readyTimeoutMs?: number;
    requireReady?: boolean;
    onEvent?: ((event: Record<string, any>) => void) | null;
    jobId?: string;
  } = {}) {
    const policy = await loadDaemonPolicy();
    await start();
    if (requireReady) await ensureReady({ timeoutMs: readyTimeoutMs });
    return enqueueDaemonJob(paths, payload, {
      timeoutMs: timeoutMs ?? policy.startupTimeoutMs,
      onEvent,
      jobId,
      maxFrameBytes: policy.ipcFrameBytes || 1_048_576
    });
  }

  return {
    paths,
    registration,
    ensure: worker.ensure,
    getPid: worker.getPid,
    writeStatus: worker.writeStatus,
    start,
    stop,
    waitReady,
    ensureReady,
    submit,
    workLoop: worker.workLoop
  };
}
