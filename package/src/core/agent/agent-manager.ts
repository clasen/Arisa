import type { CachedSession } from "./agent-session-lifecycle.js";
import type { ArisaConfig } from "../config/config-defaults.js";
import type { AgentSession, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ChatId, Logger, PiModel, SessionBridge, TaskRoute } from "../types.js";
import type { ArtifactStore } from "../artifacts/artifact-store.js";
import type { ToolRegistry } from "../tools/tool-registry.js";
import type { TaskStore } from "../tasks/task-store.js";
import { readFile, stat } from "node:fs/promises";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { clampModelThinkingLevel, createPiRuntime, hasProviderAuth } from "./pi-runtime.js";
import { resolveChatModelSelection } from "./model-selection.js";
import { appendArisaAgentsFile, arisaAgentsFile, arisaInstallDir, buildAgentRuntimeContext } from "./runtime-context.js";
import { withTimeout } from "./prompt-timeout.js";
import { buildPiToolPolicy } from "./core-tools.js";
import { createSystemShellTool } from "./system-shell-tool.js";
import { clampModelSpeed, createModelSpeedController } from "./model-speed.js";
import { arisaHomeDir } from "../../platform/paths.js";
import { AgentSessionLifecycle, formatSessionStartOperationalNotes, loadSessionStartOperationalNotes } from "./agent-session-lifecycle.js";
import {
  SubagentRunner,
  buildDelegatedTaskPrompt,
  createDelegateTaskTool,
  delegateTaskToolName,
  promptForFinalText
} from "./subagent-runner.js";
import { createPiCapabilityTools } from "./pi-capability-tools.js";
import { ToolResourceNoteStore } from "../tools/tool-resource-note-store.js";
import { materializeToolOutput } from "../tools/tool-output-materializer.js";
import { readWorkerHeapPressure, WorkerHeapCircuitBreaker } from "./worker-heap-circuit-breaker.js";
import { WorkerToolFanoutController } from "./worker-tool-fanout.js";
import { compactionRotationRequest, normalizeSessionRotationPolicy } from "./session-rotation.js";
import { AgentTurnCoordinator } from "./agent-turn-coordinator.js";
import { describePromptByFirstLine, ModelUsageStore, trackModelUsage } from "./model-usage.js";

const piValidationTimeoutMs = 60_000;
const arisaToolNames = [
  "list_tools",
  "tool_help",
  "tool_skills",
  "set_tool_config",
  "set_tool_resource_note",
  "run_tool",
  "list_scheduled_tasks",
  "cancel_scheduled_task",
  "cancel_all_scheduled_tasks",
  "create_telegram_topic",
  "initialize_telegram_topic",
  "rename_telegram_topic",
  "set_telegram_topic_icon",
  "delete_telegram_topic",
  "send_artifact"
];

const estimatedImageTokens = 1_200;

function estimateContentTokens(content: unknown) {
  if (typeof content === "string") return Math.ceil(content.length / 4);
  if (!Array.isArray(content)) return 0;
  const chars = content.reduce((total, item) => {
    if (item?.type === "image") return total + estimatedImageTokens * 4;
    if (typeof item?.text === "string") return total + item.text.length;
    if (typeof item?.thinking === "string") return total + item.thinking.length;
    if (item?.type === "toolCall") {
      return total + String(item.name || "").length + JSON.stringify(item.arguments || {}).length;
    }
    return total;
  }, 0);
  return Math.ceil(chars / 4);
}

function estimateMessageTokens(message: Record<string, any>) {
  if (["user", "assistant", "custom", "toolResult"].includes(message?.role)) {
    return estimateContentTokens(message.content);
  }
  if (message?.role === "bashExecution") {
    return Math.ceil((String(message.command || "").length + String(message.output || "").length) / 4);
  }
  if (["branchSummary", "compactionSummary"].includes(message?.role)) {
    return Math.ceil(String(message.summary || "").length / 4);
  }
  return 0;
}

function summarizeRetainedContext(messages: Record<string, any>[] = []) {
  const sizes = messages.map((message) => ({
    role: message?.role,
    tokens: estimateMessageTokens(message)
  }));
  const estimatedTokens = sizes.reduce((total, item) => total + item.tokens, 0);
  const toolResultTokens = sizes
    .filter((item) => item.role === "toolResult")
    .reduce((total, item) => total + item.tokens, 0);
  const largestMessageTokens = sizes.reduce((largest, item) => Math.max(largest, item.tokens), 0);
  return {
    messages: messages.length,
    estimatedTokens,
    toolResultPercent: estimatedTokens ? toolResultTokens / estimatedTokens * 100 : 0,
    largestMessagePercent: estimatedTokens ? largestMessageTokens / estimatedTokens * 100 : 0
  };
}

function guardTools(tools: ToolDefinition[], accessGuard: () => Promise<void>) {
  return tools.map((tool) => ({
    ...tool,
    execute: async (...args: Parameters<ToolDefinition["execute"]>) => {
      await accessGuard();
      return tool.execute(...args);
    }
  }));
}

function isLocalBaseUrl(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  } catch {
    return false;
  }
}

function requiresProviderAuth(model: PiModel) {
  return !isLocalBaseUrl(model?.baseUrl);
}

async function promptAndThrowOnAssistantError(session: AgentSession, prompt: string) {
  let assistantErrorMessage = "";
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "message_end" && (event.message as { stopReason?: string })?.stopReason === "error") {
      assistantErrorMessage = (event.message as { errorMessage?: string }).errorMessage || "assistant message ended with error";
    }
  });

  try {
    await session.prompt(prompt);
  } finally {
    unsubscribe();
  }

  if (assistantErrorMessage) {
    throw new Error(assistantErrorMessage);
  }
}

async function assertDirectory(dir: string, label: string) {
  const stats = await stat(dir);
  if (!stats.isDirectory()) {
    throw new Error(`${label} is not a directory: ${dir}`);
  }
}

// Pi compacts once context exceeds contextWindow - reserveTokens; widen the reserve so
// large-window models compact at compactAtContextTokens instead of near their limit.
export function createPiSettingsManager(config: ArisaConfig, model: PiModel) {
  const { compactAtContextTokens, ...compaction } = config.pi.compaction;
  if (!Number.isSafeInteger(compactAtContextTokens) || compactAtContextTokens <= 0) {
    throw new Error(`Invalid pi.compaction.compactAtContextTokens: ${String(compactAtContextTokens)}`);
  }
  const reserveTokens = Math.max(compaction.reserveTokens, (model?.contextWindow || 0) - compactAtContextTokens);
  return SettingsManager.inMemory({ compaction: { ...compaction, reserveTokens } });
}

async function createArisaResourceLoader({ cwd, agentDir, settingsManager }: { cwd: string; agentDir: string; settingsManager: SettingsManager }) {
  const arisaAgentsContent = await readFile(arisaAgentsFile, "utf8");
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    agentsFilesOverride: (current: Record<string, any>) => appendArisaAgentsFile(current, arisaAgentsContent)
  });
  await resourceLoader.reload();
  return resourceLoader;
}

export class AgentManager {
  config;
  describePrompt;
  artifactStore;
  toolRegistry;
  taskStore;
  logger;
  resourceNotes;
  sessionLifecycle;
  heapCircuitBreaker;
  toolFanout;
  turnCoordinator;
  subagents;
  modelUsage;
  sessions;
  pendingNewSessions;
  pendingSessionHandoffs;
  sessionClosePromises;
  artifactDeliveryHandler: ((payload: Record<string, any>) => Promise<unknown>) | null;
  capabilityService: ReturnType<typeof import("../capabilities/capability-service.js").createCapabilityService> | null;

  constructor({ config, artifactStore, toolRegistry, taskStore, logger, describePrompt = describePromptByFirstLine }: {
    config: ArisaConfig;
    artifactStore: ArtifactStore;
    toolRegistry: ToolRegistry;
    taskStore: TaskStore;
    logger?: Logger;
    describePrompt?: typeof describePromptByFirstLine;
  }) {
    this.config = config;
    this.describePrompt = describePrompt;
    this.artifactStore = artifactStore;
    this.toolRegistry = toolRegistry;
    this.taskStore = taskStore;
    this.logger = logger;
    this.resourceNotes = new ToolResourceNoteStore();
    this.sessionLifecycle = new AgentSessionLifecycle({
      logger,
      summarizeContext: summarizeRetainedContext,
      cachePolicy: config.pi.sessionCache,
      sessionRotationPolicy: config.pi.sessionRotation
    });
    this.heapCircuitBreaker = new WorkerHeapCircuitBreaker({
      lifecycle: this.sessionLifecycle,
      logger,
      config: config.pi.heapCircuitBreaker,
      measure: () => readWorkerHeapPressure({ maxWorkerRssMb: this.config.toolExecution.maxWorkerRssMb })
    });
    this.toolFanout = new WorkerToolFanoutController({
      heapCircuitBreaker: this.heapCircuitBreaker,
      logger,
      config: config.pi.toolFanout
    });
    this.turnCoordinator = new AgentTurnCoordinator({
      logger,
      config: config.pi.turnCoordinator
    });
    this.subagents = new SubagentRunner({ config: config.pi.subagents, logger });
    this.modelUsage = new ModelUsageStore({ config: config.pi.usage });
    this.sessions = this.sessionLifecycle.sessions;
    this.pendingNewSessions = this.sessionLifecycle.pendingNewSessions;
    this.pendingSessionHandoffs = this.sessionLifecycle.pendingSessionHandoffs;
    this.sessionClosePromises = this.sessionLifecycle.sessionClosePromises;
    this.artifactDeliveryHandler = null;
    this.capabilityService = null;
  }

  setCapabilityService(capabilityService: NonNullable<AgentManager["capabilityService"]>) {
    if (!capabilityService?.execute) throw new Error("AgentManager requires CapabilityService");
    this.capabilityService = capabilityService;
  }

  setArtifactDeliveryHandler(handler: NonNullable<AgentManager["artifactDeliveryHandler"]>) {
    this.artifactDeliveryHandler = handler;
  }

  async deliverArtifact(payload: Record<string, any>) {
    if (!this.artifactDeliveryHandler) throw new Error("Telegram artifact delivery is unavailable");
    return this.artifactDeliveryHandler(payload);
  }

  closeCachedSession(sessionKey: string) {
    return this.sessionLifecycle.closeCached(sessionKey);
  }

  waitForSessionClose(sessionKey: string) {
    return this.sessionLifecycle.waitForClose(sessionKey);
  }

  setConfig(config: ArisaConfig) {
    this.sessionLifecycle.resetConfigState();
    this.sessionLifecycle.setCachePolicy(config.pi.sessionCache);
    this.sessionLifecycle.setSessionRotationPolicy(config.pi.sessionRotation);
    this.heapCircuitBreaker.setConfig(config.pi.heapCircuitBreaker);
    this.toolFanout.setConfig(config.pi.toolFanout);
    this.turnCoordinator.setConfig(config.pi.turnCoordinator);
    this.subagents.setConfig(config.pi.subagents);
    this.modelUsage.setConfig(config.pi.usage);
    this.config = config;
  }

  resetSession(chatId: ChatId, options: Parameters<AgentSessionLifecycle["resetSession"]>[1] = {}) {
    this.sessionLifecycle.resetSession(chatId, options);
  }

  clearSessionCache(chatId: ChatId) {
    this.sessionLifecycle.closeCached(String(chatId));
  }

  async abortSession(chatId: ChatId) {
    const sessionKey = String(chatId);
    const context = this.sessions.get(sessionKey);
    try {
      await this.subagents.abort(sessionKey);
      await context?.session?.abort?.();
    } finally {
      await this.sessionLifecycle.closeCached(sessionKey);
    }
  }

  async getRuntimeDiagnostic() {
    const diagnostic = await this.sessionLifecycle.getDiagnostic();
    return {
      ...diagnostic,
      heapCircuitBreaker: this.heapCircuitBreaker.getDiagnostic(),
      toolFanout: this.toolFanout.getDiagnostic(),
      turnCoordinator: this.turnCoordinator.diagnostic(),
      subagents: this.subagents.diagnostic()
    };
  }

  createSessionManager(chatId: ChatId, workspaceDir = arisaInstallDir, sessionRevision = 0) {
    return this.sessionLifecycle.createSessionManager(chatId, workspaceDir, sessionRevision);
  }

  async estimatePersistedSessionBytes(session: AgentSession) {
    const sessionStats = session?.getSessionStats?.();
    const sessionFile = session?.sessionManager?.getSessionFile?.() || sessionStats?.sessionFile;
    if (!sessionFile) return 0;
    try {
      return (await stat(sessionFile)).size;
    } catch {
      return 0;
    }
  }

  async acquireSessionContext(sessionKey: string, context: CachedSession) {
    const persistedBytes = await this.estimatePersistedSessionBytes(context.session);
    this.sessionLifecycle.acquireCached(sessionKey, persistedBytes);
    context.release = () => this.releaseSessionContext(sessionKey, context);
    await this.sessionLifecycle.enforceCachePolicy({ protectedSessionKeys: [sessionKey] });
    return context;
  }

  async compactPersistedSessionIfNeeded(sessionKey: string, context: CachedSession, persistedBytes: number) {
    const policy = normalizeSessionRotationPolicy(this.config.pi.sessionRotation);
    if (!policy.enabled
      || persistedBytes <= policy.compactAtPersistedBytes
      || context.rotationRequest
      || typeof context.session?.compact !== "function") return;
    try {
      this.logger?.log("agent", `compacting ${Math.ceil(persistedBytes / 1024 / 1024)} MiB Pi session for chat ${sessionKey} before rotation`);
      await context.session.compact();
      await context.rotationCheckPromise;
    } catch (error) {
      this.logger?.error?.("agent", `persisted-size compaction failed for chat ${sessionKey}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async releaseSessionContext(sessionKey: string, context: CachedSession) {
    if (this.sessions.get(String(sessionKey)) !== context) return;
    await context.rotationCheckPromise;
    const persistedBytes = await this.estimatePersistedSessionBytes(context.session);
    if ((context.activeUsers || 0) <= 1) {
      await this.compactPersistedSessionIfNeeded(sessionKey, context, persistedBytes);
    }
    this.sessionLifecycle.releaseCached(sessionKey, persistedBytes);
    if ((context.activeUsers || 0) === 0 && context.rotationRequest) {
      const request = context.rotationRequest;
      const parentSession = context.session.sessionFile || "";
      this.logger?.log("agent", `rotating ${Math.ceil(request.persistedBytes / 1024 / 1024)} MiB Pi session for chat ${sessionKey} after compaction`);
      this.sessionLifecycle.resetSession(sessionKey, {
        handoff: request.handoff,
        parentSession,
        source: "compaction-rotation"
      });
      await this.sessionLifecycle.waitForClose(sessionKey);
      return;
    }
    await this.sessionLifecycle.enforceCachePolicy();
  }

  scheduleCompactionRotationCheck(sessionKey: string, context: CachedSession, event: import("@earendil-works/pi-coding-agent").AgentSessionEvent) {
    if (event?.type !== "compaction_end") return;
    const previous = context.rotationCheckPromise || Promise.resolve();
    context.rotationCheckPromise = previous
      .catch(() => {})
      .then(async () => {
        if (this.sessions.get(String(sessionKey)) !== context) return;
        const persistedBytes = await this.estimatePersistedSessionBytes(context.session);
        const request = compactionRotationRequest(event, persistedBytes, this.config.pi.sessionRotation);
        if (request) context.rotationRequest = request;
      })
      .catch((error: unknown) => {
        this.logger?.error?.("agent", `session rotation check failed for chat ${sessionKey}: ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  async validateAgent(config = this.config) {
    this.logger?.log("agent", "validating Pi session");
    const modelRuntime = await createPiRuntime({
      provider: config.pi.provider,
      apiKey: config.pi.apiKey
    });
    const model = modelRuntime.getModel(config.pi.provider, config.pi.model);
    if (!model) {
      throw new Error(`Model not found: ${config.pi.provider}/${config.pi.model}`);
    }
    if (requiresProviderAuth(model) && !config.pi.apiKey && !hasProviderAuth(config.pi.provider, modelRuntime)) {
      throw new Error(`No auth found for ${config.pi.provider}. Provide a Pi API key in bootstrap, or authenticate with Pi login for this provider during bootstrap.`);
    }

    const settingsManager = createPiSettingsManager(config, model);
    const { session } = await createAgentSession({
      modelRuntime,
      model,
      settingsManager,
      sessionManager: SessionManager.inMemory()
    });
    try {
      await withTimeout(promptAndThrowOnAssistantError(session, "Reply with exactly: OK"), {
        timeoutMs: piValidationTimeoutMs,
        label: "Pi validation prompt"
      });
    } finally {
      session.dispose();
    }
  }

  // Builds a Pi session with the Arisa tool surface. `delegation` adds delegate_task, which is
  // withheld from subagent sessions so a subagent can never spawn another one.
  async openPiSession({ sessionKey, modelSelection, telegram, scopeChatId, accessGuard, delegation, createSessionManager, usageTrigger, speed = modelSelection.speed }: {
    sessionKey: string;
    modelSelection: ReturnType<typeof resolveChatModelSelection>;
    telegram: SessionBridge;
    scopeChatId: ChatId;
    accessGuard?: () => Promise<void>;
    delegation: boolean;
    createSessionManager: (policy: ReturnType<typeof buildPiToolPolicy>) => { sessionManager: SessionManager; isNewSession: boolean };
    usageTrigger?: import("./model-usage.js").UsageTrigger;
    speed?: number;
  }) {
    const effectiveModelId = modelSelection.model;
    const modelRuntime = await createPiRuntime({
      provider: this.config.pi.provider,
      apiKey: this.config.pi.apiKey
    });
    const model = modelRuntime.getModel(this.config.pi.provider, effectiveModelId);
    if (!model) throw new Error(`Model not found: ${this.config.pi.provider}/${effectiveModelId}`);
    if (requiresProviderAuth(model) && !this.config.pi.apiKey && !hasProviderAuth(this.config.pi.provider, modelRuntime)) {
      throw new Error(`No auth found for ${this.config.pi.provider}. Re-run bootstrap and complete login for this provider before Telegram starts.`);
    }
    const thinkingLevel = clampModelThinkingLevel(model, modelSelection.thinkingLevel);
    const effectiveSpeed = clampModelSpeed(model, speed);

    const policy = buildPiToolPolicy({
      config: this.config,
      customToolNames: [...arisaToolNames, "system_shell", ...(delegation ? [delegateTaskToolName] : [])]
    });
    await assertDirectory(policy.workspaceDir, "pi.workspaceDir");
    const { sessionManager, isNewSession } = createSessionManager(policy);
    const hasExistingSession = sessionManager.buildSessionContext().messages.length > 0;
    this.logger?.log("agent", `${hasExistingSession ? "resuming" : "creating"} session for chat ${sessionKey} with model ${effectiveModelId} effort ${thinkingLevel} speed ${effectiveSpeed}x`);
    const telegramTarget = { current: telegram };
    const accessGuardTarget = { current: accessGuard };
    const telegramProxy: SessionBridge = {
      sendMedia: (...args) => telegramTarget.current.sendMedia(...args),
      createForumTopic: (...args) => telegramTarget.current.createForumTopic(...args),
      initializeForumTopic: (...args) => telegramTarget.current.initializeForumTopic(...args),
      renameForumTopic: (...args) => telegramTarget.current.renameForumTopic(...args),
      setForumTopicIcon: (...args) => telegramTarget.current.setForumTopicIcon(...args),
      deleteForumTopic: (...args) => telegramTarget.current.deleteForumTopic(...args),
      prepareRestartReceipt: (...args) => telegramTarget.current.prepareRestartReceipt(...args),
      cancelRestartReceipt: (...args) => telegramTarget.current.cancelRestartReceipt(...args),
      getTaskContext: (...args) => telegramTarget.current.getTaskContext?.(...args) || null,
      getAgentTaskExecution: (...args) => telegramTarget.current.getAgentTaskExecution?.(...args) || null
    };
    const assertAccess = () => accessGuardTarget.current!();
    const speedTarget: { current: ReturnType<typeof createModelSpeedController> | null } = { current: null };
    const customTools = guardTools([
      ...this.createTools(telegramProxy, scopeChatId, policy),
      createSystemShellTool({
        workspaceDir: policy.workspaceDir,
        shell: policy.shell,
        beforeRestart: (summary) => telegramProxy.prepareRestartReceipt(summary),
        cancelRestart: (receiptId: string) => telegramProxy.cancelRestartReceipt(receiptId)
      }),
      ...(delegation ? [createDelegateTaskTool({
        run: ({ task, label }: { task: string; label: string }) => this.runSubagent({
          parentKey: sessionKey,
          kind: "delegate",
          label,
          modelSelection,
          telegram: telegramProxy,
          scopeChatId,
          accessGuard: assertAccess,
          speed: speedTarget.current!.speed,
          execute: (session: AgentSession) => promptForFinalText(session, buildDelegatedTaskPrompt(task))
        })
      })] : [])
    ], assertAccess);
    const settingsManager = createPiSettingsManager(this.config, model);
    const resourceLoader = await createArisaResourceLoader({
      cwd: policy.workspaceDir,
      agentDir: arisaHomeDir,
      settingsManager
    });
    const { session } = await createAgentSession({
      cwd: policy.workspaceDir,
      agentDir: arisaHomeDir,
      resourceLoader,
      modelRuntime,
      model,
      thinkingLevel,
      tools: policy.tools,
      excludeTools: policy.excludeTools,
      customTools,
      settingsManager,
      sessionManager
    });
    const speedController = createModelSpeedController(session.agent.streamFunction, effectiveSpeed);
    session.agent.streamFunction = speedController.streamFn;
    speedTarget.current = speedController;
    trackModelUsage(session, {
      store: this.modelUsage,
      chatId: scopeChatId,
      getSpeed: () => speedController.speed,
      describePrompt: this.describePrompt,
      trigger: usageTrigger,
      logger: this.logger
    });

    if (!hasExistingSession) {
      this.logger?.log("agent", `created new session for chat ${sessionKey}`);
      this.logger?.log("agent", `runtime context for chat ${sessionKey}:\n${buildAgentRuntimeContext({
        workspaceDir: policy.workspaceDir,
        coreTools: policy.coreTools
      })}`);
    }
    return { session, speedController, telegramTarget, accessGuardTarget, isNewSession };
  }

  // Runs one task in an ephemeral in-memory session that starts without the chat history.
  async runSubagent({ parentKey, kind, label, modelSelection, telegram, scopeChatId, accessGuard, speed, execute }: {
    parentKey: string;
    kind: string;
    label: string;
    modelSelection: ReturnType<typeof resolveChatModelSelection>;
    telegram: SessionBridge;
    scopeChatId: ChatId;
    accessGuard?: () => Promise<void>;
    speed: number;
    execute: (session: AgentSession) => Promise<string>;
  }) {
    return this.subagents.run({
      parentKey,
      kind,
      label,
      execute,
      openSession: async (runId: string) => {
        const { session } = await this.openPiSession({
          sessionKey: `${parentKey}#${runId}`,
          modelSelection,
          telegram,
          scopeChatId,
          accessGuard,
          delegation: false,
          usageTrigger: kind === "delegate" ? { kind, detail: label } : undefined,
          speed,
          createSessionManager: (policy: ReturnType<typeof buildPiToolPolicy>) => {
            const sessionManager = SessionManager.inMemory(policy.workspaceDir);
            const operationalNotes = formatSessionStartOperationalNotes(loadSessionStartOperationalNotes());
            if (operationalNotes) {
              sessionManager.appendCustomMessageEntry("arisa-operational-notes", operationalNotes, false, { source: "session-start" });
            }
            return { sessionManager, isNewSession: false };
          }
        });
        return session;
      }
    });
  }

  // Scheduled tasks and external events run isolated so they neither pay for nor pollute the chat context.
  async runIsolatedAutomation({ sessionKey, label, telegram, scopeChatId, accessGuard, execute }: {
    sessionKey: string;
    label: string;
    telegram: SessionBridge;
    scopeChatId: ChatId;
    accessGuard?: () => Promise<void>;
    execute: (session: AgentSession) => Promise<string>;
  }) {
    await this.heapCircuitBreaker.admit();
    return this.runSubagent({
      parentKey: String(sessionKey),
      kind: "automation",
      label,
      modelSelection: resolveChatModelSelection(this.config, String(sessionKey)),
      telegram,
      scopeChatId,
      accessGuard,
      speed: 1,
      execute
    });
  }

  async getSessionContext(chatId: ChatId, telegram: SessionBridge, { scopeChatId = chatId, accessGuard = async () => {} }: { scopeChatId?: ChatId; accessGuard?: () => Promise<void> } = {}) {
    await this.heapCircuitBreaker.admit();
    const sessionKey = String(chatId);
    const modelSelection = resolveChatModelSelection(this.config, sessionKey);
    const effectiveModelId = modelSelection.model;
    const effectiveModelKey = `${modelSelection.provider}/${effectiveModelId}@${modelSelection.sessionRevision}`;
    if (this.sessions.has(sessionKey)) {
      const existing = this.sessions.get(sessionKey);
      if (existing?.modelKey === effectiveModelKey) {
        const desiredThinkingLevel = clampModelThinkingLevel(existing.session.model, modelSelection.thinkingLevel);
        if (existing.session.thinkingLevel !== desiredThinkingLevel) {
          this.logger?.log("agent", `updating effort for chat ${sessionKey}: ${existing.session.thinkingLevel} -> ${desiredThinkingLevel}`);
          existing.session.setThinkingLevel(desiredThinkingLevel);
        }
        const desiredSpeed = clampModelSpeed(existing.session.model, modelSelection.speed);
        if (existing.speedController.speed !== desiredSpeed) {
          this.logger?.log("agent", `updating speed for chat ${sessionKey}: ${existing.speedController.speed}x -> ${desiredSpeed}x`);
          existing.speedController.setSpeed(desiredSpeed);
        }
        existing.telegramTarget.current = telegram;
        existing.accessGuardTarget.current = accessGuard;
        this.logger?.log("agent", `reusing session for chat ${sessionKey}`);
        return this.acquireSessionContext(sessionKey, existing);
      }
      this.logger?.log("agent", `model changed for chat ${sessionKey}: ${existing?.modelKey || "unknown"} -> ${effectiveModelKey}; recreating session`);
      this.closeCachedSession(sessionKey);
      this.pendingNewSessions.add(sessionKey);
    }

    const { session, speedController, telegramTarget, accessGuardTarget, isNewSession } = await this.openPiSession({
      sessionKey,
      modelSelection,
      telegram,
      scopeChatId,
      accessGuard,
      delegation: this.config.pi.subagents.enabled,
      createSessionManager: (policy: ReturnType<typeof buildPiToolPolicy>) => this.createSessionManager(sessionKey, policy.workspaceDir, modelSelection.sessionRevision)
    });

    const ctx: CachedSession = {
      session,
      modelId: effectiveModelId,
      modelKey: effectiveModelKey,
      speedController,
      telegramTarget,
      accessGuardTarget,
      rotationCheckPromise: Promise.resolve(),
      rotationRequest: null
    };
    session.subscribe((event) => this.scheduleCompactionRotationCheck(sessionKey, ctx, event));
    this.sessions.set(sessionKey, ctx);
    if (isNewSession) this.sessionLifecycle.completeNewSession(sessionKey);
    return this.acquireSessionContext(sessionKey, ctx);
  }

  async setModelSpeed(chatId: ChatId, speed: number) {
    const context = this.sessions.get(String(chatId));
    if (!context) return speed;
    const effectiveSpeed = clampModelSpeed(context.session.model, speed);
    context.speedController.setSpeed(effectiveSpeed);
    return effectiveSpeed;
  }

  async close() {
    this.turnCoordinator.close();
    await this.subagents.abortAll();
    await this.sessionLifecycle.closeAll();
  }

  async runTurn<T>(options: Parameters<AgentTurnCoordinator["acquire"]>[0], work: () => Promise<T>) {
    if (typeof work !== "function") throw new Error("Agent turn work is required");
    return this.turnCoordinator.run(options, work);
  }

  async runTool({ name, request, chatId, taskContext = null }: { name: string; request: Record<string, any>; chatId: ChatId; taskContext?: TaskRoute | null }) {
    await this.toolRegistry.load();
    this.logger?.log("agent", `run_tool ${name}`);
    const resourceId = String(request?.resourceId || "").trim();
    const resourceNote = resourceId
      ? await this.resourceNotes.get(chatId, name, resourceId)
      : "";
    const enrichedRequest = resourceNote ? { ...request, resourceId, resourceNote } : request;
    const result = await this.toolRegistry.run({ name, request: enrichedRequest, chatId });

    return materializeToolOutput({
      result,
      name,
      chatId,
      artifactStore: this.artifactStore,
      taskStore: this.taskStore,
      taskContext
    });
  }

  createTools(telegram: SessionBridge, chatId: ChatId, policy = buildPiToolPolicy({ config: this.config, customToolNames: arisaToolNames })) {
    return createPiCapabilityTools({
      capabilityService: this.capabilityService!,
      telegram,
      chatId,
      policy,
      logger: this.logger,
      toolFanout: this.toolFanout
    });
  }

}
