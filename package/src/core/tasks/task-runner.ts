import type { ArisaError, Logger, Task } from "../types.js";
import type { TaskStore } from "./task-store.js";

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export class NonRetryableTaskError extends Error {
  name;
  retryable;

  constructor(message: string) {
    super(message);
    this.name = "NonRetryableTaskError";
    this.retryable = false;
  }
}

export function createTaskRunner({ taskStore, dispatch, laneKey = (task: Task) => task.id, onTerminalFailure, logger, claimLimit = 10 }: {
  taskStore: TaskStore;
  dispatch: (task: Task) => Promise<void>;
  laneKey?: (task: Task) => string;
  onTerminalFailure?: (details: { task: Task; result: Task; error: unknown }) => Promise<void>;
  logger?: Logger;
  claimLimit?: number;
}) {
  if (!taskStore || typeof dispatch !== "function") {
    throw new Error("Task runner requires taskStore and dispatch");
  }

  async function reportTerminalFailure(task: Task, updated: Task | null, error: unknown) {
    const isTerminal = updated?.status === "failed"
      || updated?.status === "outcome_uncertain"
      || updated?.terminalFailure === true
      || updated?.authBlockedNew === true;
    if (!isTerminal || typeof onTerminalFailure !== "function") return;
    try {
      await onTerminalFailure({ task, result: updated, error });
    } catch (notificationError) {
      logger?.log("tasks", `task ${task.id} failure notification failed: ${errorMessage(notificationError)}`);
    }
  }

  const lanes = new Map();

  async function executeClaimedTask(task: Task) {
    try {
      const started = await taskStore.markExecutionStarted(task.id);
      if (!started) return { taskId: task.id, status: "missing" };
      await dispatch(task);
    } catch (error) {
      const updated = (error as ArisaError)?.authBlocked === true
        ? await taskStore.blockAuth(task.id, error, (error as ArisaError).authResolution)
        : await taskStore.retryOrFail(task.id, error, {
            retryable: (error as ArisaError)?.retryable !== false,
            ...((error as ArisaError)?.outcomeUncertain === true ? { outcomeUncertain: true } : {})
          });
      return reportFailure(task, updated, error);
    }

    try {
      await taskStore.complete(task.id);
    } catch (error) {
      // Dispatch succeeded. Retrying the action could repeat an external effect.
      const updated = await taskStore.retryOrFail(task.id, error, { retryable: false, outcomeUncertain: true });
      return reportFailure(task, updated, error);
    }
    logger?.log("tasks", `task ${task.id} completed after confirmed execution`);
    return { taskId: task.id, status: "completed" };
  }

  async function reportFailure(task: Task, updated: Task | null, error: unknown) {
    const status = updated?.status || "missing";
    logger?.log("tasks", `task ${task.id} ${status}: ${errorMessage(error)}`);
    await reportTerminalFailure(task, updated, error);
    return { taskId: task.id, status, error: errorMessage(error) };
  }

  function runClaimedTask(task: Task) {
    const key = String(laneKey(task));
    const previous = lanes.get(key) || Promise.resolve();
    const running = previous.catch(() => {}).then(() => executeClaimedTask(task));
    lanes.set(key, running);
    running.then(
      () => { if (lanes.get(key) === running) lanes.delete(key); },
      () => { if (lanes.get(key) === running) lanes.delete(key); }
    );
    return running;
  }

  async function dispatchDueTasks() {
    const tasks = await taskStore.claimDue(claimLimit);
    return Promise.all(tasks.map(runClaimedTask));
  }

  return { dispatchDueTasks, runClaimedTask };
}
