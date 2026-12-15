export const daemonConfigDefaults = Object.freeze({
  supervisorIntervalMs: 5_000,
  heartbeatIntervalMs: 5_000,
  heartbeatStaleMs: 20_000,
  healthIntervalMs: 30_000,
  healthTimeoutMs: 120_000,
  healthRetryLimit: 2,
  healthRetryBackoffMs: 1_000,
  restartLimit: 3,
  restartBackoffMs: 2_000,
  restartBackoffMaxMs: 60_000,
  startupTimeoutMs: 120_000,
  stopTimeoutMs: 3_000,
  queuePollIntervalMs: 250,
  journalRetentionMs: 24 * 60 * 60_000,
  journalMaxCompleted: 2_048,
  journalSweepIntervalMs: 5 * 60_000,
  streamBufferBytes: 1_048_576,
  ipcFrameBytes: 1_048_576
});

export const toolExecutionConfigDefaults = Object.freeze({
  defaultCapacity: 2,
  maxQueuedPerClass: 100,
  maxWorkerRssMb: 384,
  maxSwapUsedPercent: 95,
  initialToolMemoryMb: 384,
  minimumToolMemoryMb: 128,
  maximumToolMemoryMb: 4096,
  systemReserveMb: 128,
  coreReserveMb: 384,
  toolHeapPercent: 65,
  toolMemoryHighPercent: 85,
  toolSwapMaxMb: 128,
  toolMemoryPollIntervalMs: 500,
  capacities: Object.freeze({ browser: 1, orchestrator: 1 })
});

export const telegramConfigDefaults = Object.freeze({
  modelPickerPageSize: 8,
  busyMessageMode: "steer",
  streamReplies: true,
  replyDraftIntervalMs: 6_000,
  replyDraftKeepAliveMs: 20_000,
  ownerWorkspaceGroups: Object.freeze({})
});

export const doctorConfigDefaults = Object.freeze({
  contextWarningPercent: 70,
  contextCriticalPercent: 90,
  contextInefficientMinTokens: 32_000,
  contextToolResultWarningPercent: 60,
  contextSingleMessageWarningPercent: 50
});

export const cliLogConfig = Object.freeze({
  recentLines: 100,
  followPollIntervalMs: 250
});

export const serviceConfigDefaults = Object.freeze({
  shutdownTimeoutMs: 15_000,
  shutdownPollIntervalMs: 100,
  workerRestartLimit: 3,
  workerRestartBackoffMs: 2_000,
  workerRestartBackoffMaxMs: 60_000,
  workerStableRuntimeMs: 60_000
});

export const taskConfigDefaults = Object.freeze({
  agentTimeoutMs: 15 * 60_000,
  eventTimeoutMs: 5 * 60_000
});

export const piConfigDefaults = Object.freeze({
  thinkingLevel: "medium",
  speed: 1,
  sessionCache: Object.freeze({
    maxSessions: 3,
    maxPersistedBytes: 48 * 1024 * 1024
  }),
  sessionRotation: Object.freeze({
    enabled: true,
    compactAtPersistedBytes: 24 * 1024 * 1024,
    maxPersistedBytes: 32 * 1024 * 1024
  }),
  heapCircuitBreaker: Object.freeze({
    enabled: true,
    softPercent: 70,
    criticalPercent: 82,
    waitMs: 15_000,
    pollMs: 500
  }),
  toolFanout: Object.freeze({
    enabled: true,
    maxConcurrent: 2,
    pressureConcurrent: 1,
    serializePercent: 60
  }),
  turnCoordinator: Object.freeze({
    enabled: true,
    backgroundQueueTtlMs: 10 * 60_000,
    interactiveQueueTtlMs: 0,
    interactiveQuietMs: 2_000,
    maxQueued: 100
  }),
  compaction: Object.freeze({
    enabled: true,
    reserveTokens: 120_000,
    keepRecentTokens: 20_000,
    compactAtContextTokens: 80_000
  }),
  subagents: Object.freeze({
    enabled: true,
    isolateAutomations: true,
    maxModelCalls: 80,
    timeoutMs: 15 * 60_000,
    parentNoteMaxChars: 1_500
  }),
  usage: Object.freeze({
    windowMs: 24 * 60 * 60_000,
    reportRows: 12
  })
});

type ConfigValues<T> = {
  -readonly [K in keyof T]: T[K] extends number ? number
    : T[K] extends string ? string
    : T[K] extends boolean ? boolean
    : ConfigValues<T[K]>;
};

export interface ChatModel {
  provider: string;
  model: string;
  thinkingLevel?: string;
  speed?: number;
  sessionRevision?: number;
}

export interface ArisaConfig {
  telegram: ConfigValues<typeof telegramConfigDefaults> & {
    token: string;
    maxChatIds: number;
    authorizedChatIds: (number | string)[];
    chatMeta: Record<string, { languageCode?: string; busyMessageMode?: string }>;
    ownerWorkspaceGroups: Record<string, {
      ownerChatId: number;
      generalTopicId?: number;
      replyTopics?: Record<string, { name: string; description?: string }>;
    }>;
  };
  pi: ConfigValues<typeof piConfigDefaults> & {
    provider: string;
    model: string;
    apiKey: string;
    chatModels?: Record<string, ChatModel>;
    workspaceDir?: string;
    tools?: string[];
    excludeTools?: string[];
    shellPath?: string;
    shellTimeoutMs?: number;
  };
  toolExecution: ConfigValues<typeof toolExecutionConfigDefaults> & { capacities: Record<string, number> };
  daemons: ConfigValues<typeof daemonConfigDefaults>;
  doctor: ConfigValues<typeof doctorConfigDefaults>;
  service: ConfigValues<typeof serviceConfigDefaults>;
  tasks: ConfigValues<typeof taskConfigDefaults>;
  createdAt?: string;
}

// Models Pi no longer offers, mapped to their replacement for the same provider.
const retiredModels: Readonly<Record<string, Record<string, string>>> = Object.freeze({
  "openai-codex": Object.freeze({ "gpt-5.5": "gpt-6.1-sol" })
});

function currentModel(provider: string, model: string) {
  return retiredModels[provider]?.[model] ?? model;
}

function cloneChatModels(chatModels: Record<string, ChatModel> | undefined) {
  if (!chatModels || typeof chatModels !== "object") return chatModels;
  return Object.fromEntries(Object.entries(chatModels).map(([chatId, selection]) => [
    chatId,
    selection && typeof selection === "object"
      ? { ...selection, ...(selection.model !== undefined ? { model: currentModel(selection.provider, selection.model) } : {}) }
      : selection
  ]));
}

export function applyConfigDefaults(config: Record<string, any>): ArisaConfig {
  const normalized = { ...config };
  delete normalized.agent;
  delete normalized.prime;
  const configuredPi = normalized.pi || {};

  return {
    ...normalized,
    telegram: {
      ...telegramConfigDefaults,
      ...(config.telegram || {})
    },
    toolExecution: {
      ...toolExecutionConfigDefaults,
      ...(config.toolExecution || {}),
      capacities: {
        ...toolExecutionConfigDefaults.capacities,
        ...(config.toolExecution?.capacities || {})
      }
    },
    doctor: {
      ...doctorConfigDefaults,
      ...(config.doctor || {})
    },
    service: {
      ...serviceConfigDefaults,
      ...(config.service || {})
    },
    tasks: {
      ...taskConfigDefaults,
      ...(config.tasks || {})
    },
    pi: {
      ...piConfigDefaults,
      ...configuredPi,
      ...(configuredPi.model !== undefined ? { model: currentModel(configuredPi.provider, configuredPi.model) } : {}),
      sessionCache: {
        ...piConfigDefaults.sessionCache,
        ...(configuredPi.sessionCache || {})
      },
      sessionRotation: {
        ...piConfigDefaults.sessionRotation,
        ...(configuredPi.sessionRotation || {})
      },
      heapCircuitBreaker: {
        ...piConfigDefaults.heapCircuitBreaker,
        ...(configuredPi.heapCircuitBreaker || {})
      },
      toolFanout: {
        ...piConfigDefaults.toolFanout,
        ...(configuredPi.toolFanout || {})
      },
      turnCoordinator: {
        ...piConfigDefaults.turnCoordinator,
        ...(configuredPi.turnCoordinator || {})
      },
      compaction: {
        ...piConfigDefaults.compaction,
        ...(configuredPi.compaction || {})
      },
      subagents: {
        ...piConfigDefaults.subagents,
        ...(configuredPi.subagents || {})
      },
      usage: {
        ...piConfigDefaults.usage,
        ...(configuredPi.usage || {})
      },
      chatModels: cloneChatModels(configuredPi.chatModels)
    },
    daemons: {
      ...daemonConfigDefaults,
      ...(config.daemons || {})
    }
  };
}
