import type { Task } from "../types.js";

export function taskWithoutCallerRouting(task: Partial<Task> = {}) {
  const { route: _route, ...safeTask } = task;
  const payload = { ...(safeTask.payload || {}) };
  delete payload.chatId;
  delete payload.telegramContext;
  return { ...safeTask, payload };
}
