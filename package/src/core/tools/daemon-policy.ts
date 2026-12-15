import { loadConfig } from "../config/config-store.js";

export async function loadDaemonPolicy() {
  const config = await loadConfig();
  return config.daemons;
}

export function retryDelay(attempt: number, { restartBackoffMs, restartBackoffMaxMs }: { restartBackoffMs: number; restartBackoffMaxMs: number }) {
  return Math.min(restartBackoffMaxMs, restartBackoffMs * (2 ** Math.max(0, attempt - 1)));
}
