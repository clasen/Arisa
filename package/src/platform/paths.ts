import type { ChatId, DaemonScope } from "../core/types.js";
import { mkdir } from "node:fs/promises";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const arisaPackageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const arisaHomeDir = process.env.ARISA_HOME
  ? path.resolve(process.env.ARISA_HOME)
  : path.join(os.homedir(), ".arisa");
export const stateDir = path.join(arisaHomeDir, "state");
export const tuiSessionsDir = path.join(stateDir, "pi-tui-sessions");
export const configFile = path.join(stateDir, "config.json");
export const piAuthFile = path.join(stateDir, "pi-auth.json");
export const servicePidFile = path.join(stateDir, "arisa.pid");
export const serviceLogFile = path.join(stateDir, "arisa.log");
export const restartReceiptFile = path.join(stateDir, "restart-receipt.json");
export const sessionStartOperationalNotesFile = path.join(stateDir, "session-start-operational-notes.json");
export function createIpcSocketPath({ homeDir = arisaHomeDir, platform = process.platform }: { homeDir?: string; platform?: NodeJS.Platform } = {}) {
  if (platform === "win32") {
    const suffix = crypto.createHash("sha256").update(homeDir).digest("hex").slice(0, 16);
    return `\\\\.\\pipe\\arisa-${suffix}`;
  }
  return path.join(homeDir, "state", "arisa.sock");
}

export const arisaIpcSocketFile = createIpcSocketPath();
export const tasksFile = path.join(stateDir, "tasks.json"); // Legacy migration source; retained unchanged.
export const tasksDatabaseFile = path.join(stateDir, "tasks.sqlite");
export const toolsDir = path.join(arisaHomeDir, "tools");
export const chatsDir = path.join(arisaHomeDir, "chats");
export const toolStateDir = path.join(stateDir, "tools");

export function requireToolName(toolName: string) {
  const name = String(toolName ?? "");
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(name)) {
    throw new Error(`Invalid tool name: ${name || "empty"}`);
  }
  return name;
}

export function getChatDir(chatId: ChatId) {
  return path.join(chatsDir, String(chatId));
}

export function getChatArtifactsDir(chatId: ChatId) {
  return path.join(getChatDir(chatId), "artifacts");
}

// Legacy JSON index; retained unchanged as a migration backup.
export function getChatArtifactsIndexFile(chatId: ChatId) {
  return path.join(getChatDir(chatId), "state", "artifacts.json");
}

export function getChatArtifactsDatabaseFile(chatId: ChatId) {
  return path.join(getChatDir(chatId), "state", "artifacts.sqlite");
}

export function getChatSessionSeedFile(chatId: ChatId) {
  return path.join(getChatDir(chatId), "state", "session-seed.jsonl");
}

export function getChatLegacyConversationHistoryFile(chatId: ChatId) {
  return path.join(getChatDir(chatId), "state", "conversation.jsonl");
}

export function getChatToolUsageFile(chatId: ChatId) {
  return path.join(getChatDir(chatId), "state", "tool-usage.json");
}

export function getChatModelUsageFile(chatId: ChatId) {
  return path.join(getChatDir(chatId), "state", "model-usage.json");
}

export function getChatToolResourceNotesFile(chatId: ChatId) {
  return path.join(getChatDir(chatId), "state", "tool-resource-notes.json");
}

export function getChatTelegramWorkspacesFile(chatId: ChatId) {
  return path.join(getChatDir(chatId), "state", "telegram-workspaces.json");
}

export function getChatToolStateDir(chatId: ChatId, toolName: string) {
  return path.join(getChatDir(chatId), "state", "tools", requireToolName(toolName));
}

export function normalizeDaemonScope(scope: DaemonScope = { type: "global" }) {
  if (!scope || scope === "global" || (typeof scope === "object" && scope.type === "global")) {
    return { type: "global" as const };
  }
  if (scope === "chat") {
    throw new Error("chat daemon scope requires chatId");
  }
  if (scope.type !== "chat") {
    throw new Error(`Unsupported daemon scope: ${scope.type || scope}`);
  }
  const chatId = String(scope.chatId ?? "").trim();
  if (!/^-?\d+$/.test(chatId)) {
    throw new Error(`Invalid chat daemon scope: ${chatId || "missing chatId"}`);
  }
  return { type: "chat" as const, chatId };
}

export function getDaemonInstanceId(scope: DaemonScope = { type: "global" }) {
  const normalized = normalizeDaemonScope(scope);
  return normalized.type === "global" ? "global" : `chat:${normalized.chatId}`;
}

export function getDaemonInstanceDir(toolName: string, scope: DaemonScope = { type: "global" }) {
  const normalized = normalizeDaemonScope(scope);
  return normalized.type === "global"
    ? getToolStateDir(toolName)
    : path.join(getChatToolStateDir(normalized.chatId, toolName), "daemon");
}

export function getChatPiSessionsDir(chatId: ChatId, sessionRevision = 0) {
  if (!Number.isSafeInteger(sessionRevision) || sessionRevision < 0) {
    throw new Error(`Invalid Pi session revision: ${sessionRevision}`);
  }
  const sessionsDir = path.join(getChatDir(chatId), "state", "pi-sessions");
  return sessionRevision === 0
    ? sessionsDir
    : path.join(sessionsDir, String(sessionRevision));
}

export function getToolDir(toolName: string) {
  return path.join(toolsDir, requireToolName(toolName));
}

export function getToolConfigPath(toolName: string) {
  return path.join(getToolDir(toolName), "config.js");
}

export function getChatConfigDir(chatId: ChatId) {
  return path.join(getChatDir(chatId), "config");
}

export function getChatTmpDir(chatId: ChatId) {
  return path.join(getChatDir(chatId), "tmp");
}

export function getChatToolConfigPath(chatId: ChatId, toolName: string) {
  return path.join(getChatConfigDir(chatId), "tools", requireToolName(toolName), "config.js");
}

export function getToolStateDir(toolName: string) {
  return path.join(toolStateDir, requireToolName(toolName));
}

export function getOfficialToolBaselinesDir() {
  return path.join(getToolStateDir("official-tool-sync"), "baselines");
}

export function getToolTmpDir(toolName: string) {
  return path.join(getToolStateDir(toolName), "tmp");
}

export function getChatToolTmpDir(chatId: ChatId, toolName: string) {
  return path.join(getChatTmpDir(chatId), "tools", toolName);
}

export async function ensureArisaHome() {
  await mkdir(stateDir, { recursive: true });
  await mkdir(toolsDir, { recursive: true });
  await mkdir(chatsDir, { recursive: true });
}
