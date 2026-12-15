import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { daemonPaths } from "./tools/daemon-processes.js";

export type ChatId = string | number;
export interface Logger {
  verbose: boolean;
  log(scope: string, message: string): void;
  error(scope: string, message: string): void;
}

export type PiModel = ReturnType<ModelRuntime["getModels"]>[number];
export type DaemonPaths = ReturnType<typeof daemonPaths>;
export interface ArisaError extends NodeJS.ErrnoException {
  retryable?: boolean;
  outcomeUncertain?: boolean;
  authBlocked?: boolean;
  authResolution?: Record<string, unknown>;
  description?: string;
}
export type DaemonScope = "global" | "chat" | { type: string; chatId?: ChatId };
export type DaemonIdentity = { toolName: string; scope?: DaemonScope };
export interface DaemonRecord {
  toolName: string;
  scope: { type: string; chatId?: ChatId };
  entryPath: string;
  instanceId?: string;
  autoStart?: boolean;
  startupContext?: Record<string, unknown>;
}

export interface TaskRoute {
  transport: string;
  destination: { chatId: ChatId; threadId?: number | null };
}

export interface RoutingContext {
  chat?: { id: ChatId; type?: string; is_forum?: boolean };
  from?: { id: ChatId };
  message?: { message_thread_id?: number | null };
  msg?: { message_thread_id?: number | null };
}

export type PromptContext = RoutingContext & { api: import("grammy").Api };
export type TelegramRoute = {
  ok?: true;
  sessionId: string;
  scopeChatId: ChatId;
  transportChatId: ChatId;
  threadId: number | null;
  privateTopics?: boolean;
  topicThreadId?: number | null;
  generalTopicId?: number | null;
  agentTaskExecution?: { blockedAuth: { error: string; resolution: Record<string, unknown>; toolName: string } | null };
} & ({ workspace: true; ownerChatId: ChatId } | { workspace: false; ownerChatId?: undefined });

export interface SessionBridge {
  sendMedia(path: string, options?: { method?: string; caption?: string; filename?: string }): Promise<unknown>;
  createForumTopic(name: string, context: string, emoji?: string): Promise<unknown>;
  initializeForumTopic(input: { messageThreadId: number; name: string; context: string }): Promise<unknown>;
  renameForumTopic(input: { messageThreadId?: number; name: string }): Promise<unknown>;
  setForumTopicIcon(input: { messageThreadId?: number; emoji: string }): Promise<unknown>;
  deleteForumTopic(input: { messageThreadId: number }): Promise<unknown>;
  prepareRestartReceipt(summary?: string): Promise<{ id: string }>;
  cancelRestartReceipt(receiptId: string): Promise<unknown>;
  getTaskContext(): TaskRoute | null;
  getAgentTaskExecution(): TelegramRoute["agentTaskExecution"] | null;
}

export interface Artifact {
  id: string;
  chatId: string;
  kind: string;
  mimeType: string;
  createdAt: string;
  path?: string;
  text?: string;
  source?: Record<string, unknown>;
  metadata: Record<string, unknown> & { delivery?: { method?: string } };
}

export interface TaskFilter {
  id?: string;
  chatId?: ChatId;
  status?: string;
  kind?: string;
  activeOnly?: boolean;
  activeFirst?: boolean;
  limit?: number;
  due?: { now: number; limit: number };
  recovery?: boolean;
  empty?: boolean;
}

export interface Task {
  id: string;
  status: string;
  kind: string;
  createdAt: string;
  updatedAt: string;
  runAt: string;
  payload: {
    chatId?: ChatId;
    prompt?: string;
    toolName?: string;
    resourceId?: string;
    artifactId?: string;
    acknowledgement?: string;
    args?: Record<string, unknown>;
    telegramContext?: { transportChatId: ChatId; messageThreadId?: number };
    [key: string]: unknown;
  };
  source: { toolName?: string; resourceId?: string; chatId?: ChatId; [key: string]: unknown };
  route: TaskRoute | null;
  recurrence?: { type: string; everySeconds: number } | null;
  attempts: number;
  retry?: { maxAttempts: number; baseDelaySeconds: number; maxDelaySeconds: number; multiplier: number };
  authBlock?: { toolName?: string; firstBlockedAt: string; lastCheckedAt: string; retryAfterSeconds: number; probeArgs: Record<string, unknown> };
  startedAt?: string;
  claimedAt?: string;
  executionStartedAt?: string;
  completedAt?: string;
  failedAt?: string;
  uncertainAt?: string;
  lastError?: string;
  error?: string;
  lastOutcome?: string;
  lastRunAt?: string;
  lastClaimedAt?: string;
  lastExecutionStartedAt?: string;
  lastCompletedAt?: string;
  lastFailedAt?: string;
  consecutiveFailures?: number;
  payloadCompacted?: boolean;
  terminalFailure?: boolean;
  authBlockedNew?: boolean;
}

export interface WorkspaceTopic {
  threadId: number;
  name: string;
  description?: string;
  nameImplicit?: boolean;
  status?: string;
  source?: string;
  createdAt?: string;
  updatedAt?: string;
}
