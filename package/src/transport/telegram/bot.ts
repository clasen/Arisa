import type { ChatState } from "./chat-queue.js";
import type { ArisaConfig } from "../../core/config/config-defaults.js";
import type { ArisaError, ChatId, Logger, PromptContext, TaskRoute, TelegramRoute } from "../../core/types.js";
import type { Context } from "grammy";
import type { ArtifactStore } from "../../core/artifacts/artifact-store.js";
import type { ToolRegistry } from "../../core/tools/tool-registry.js";
import type { TaskStore } from "../../core/tasks/task-store.js";
import type { AgentManager } from "../../core/agent/agent-manager.js";
import { Bot } from "grammy";
import { authorizeChat } from "./auth.js";
import { renderTelegramHtml } from "./text-format.js";
import { buildPiAuthTelegramMessage, getErrorMessage, getPiAuthIssue } from "../../core/agent/auth-flow.js";
import { createTelegramAuthController } from "./telegram-auth-controller.js";
import { SessionSeedStore } from "../../core/conversation/session-seed-store.js";
import { formatDoctorReport } from "../../runtime/doctor.js";
import { ToolResourceNoteStore } from "../../core/tools/tool-resource-note-store.js";
import { formatUpdateReport } from "../../runtime/update-manager.js";
import { cancelRestartReceipt, deliverRestartReceipt, prepareRestartReceipt } from "../../runtime/restart-receipt.js";
import { consumeWorkerRecoveryReport, loadWorkerRecoveryReport } from "../../runtime/worker-recovery-report.js";
import { buildUpdatePicker, createTelegramUpdateCallbackHandler } from "./update-command.js";
import { createTelegramModelControls } from "./model-controls.js";
import { createTelegramModelCallbackHandler } from "./model-callback.js";
import { createTelegramTaskDispatcher } from "./task-dispatcher.js";
import { createTelegramSessionBridgeController } from "./telegram-session-bridge.js";
import { createTelegramToolsCommandHandler } from "./telegram-tools-command.js";
import { createTelegramUsageCommandHandler } from "./telegram-usage-command.js";
import { createTelegramWorkspaceController } from "./telegram-workspace-controller.js";
import { resolveTelegramWorkspaceRoute } from "./workspace-group.js";
import { migrateLegacyReplyTopics, WorkspaceTopicStore } from "./workspace-topic-store.js";
import { buildReactionPrompt, buildStartupMessage } from "./prompt-builders.js";
import { createChatStateStore, resolveTelegramBusyMessageMode } from "./chat-queue.js";
import { createTelegramPromptController } from "./telegram-prompt-controller.js";
export {
  createChatStateStore,
  drainChatPromptQueue,
  queueChatPrompt,
  resolveTelegramBusyMessageMode,
  routeBusyPrompt
} from "./chat-queue.js";

export {
  buildAsyncTaskPrompt,
  buildPrompt,
  buildReactionPrompt,
  collectText,
  isAutomationPrompt,
  isSilentReply,
  automationPromptSpeedOptions,
  shouldIncludeArtifactReference,
  withPromptSpeed
} from "./prompt-builders.js";

export function isProcessableTelegramMessage(message: Record<string, any> = {}) {
  return Boolean(
    String(message.text || "").trim()
    || message.voice
    || message.audio
    || message.video
    || message.document
    || message.photo?.length
    || message.location
    || message.venue
  );
}

export function resolveIncomingBusyMessageMode({ config, route, message }: { config: ArisaConfig; route: TelegramRoute; message: Context["message"] }) {
  if (route?.workspace && !route.privateTopics) return "queue";
  if (typeof message?.text !== "string") return "queue";
  return resolveTelegramBusyMessageMode(config, route?.sessionId);
}

export function buildTopicInitializationHandoff({ name, context }: { name: string; context: string }) {
  return [
    `Telegram topic: ${String(name || "").trim()}`,
    "This topic has an isolated conversation session.",
    "Use the following as background context. Do not repeat it unless the user asks.",
    String(context || "").trim()
  ].filter(Boolean).join("\n\n");
}

export const telegramCommands = Object.freeze([
  { command: "new", description: "New chat context" },
  { command: "restart", description: "Restart Arisa" },
  { command: "doctor", description: "Check runtime health" },
  { command: "update", description: "Check and apply updates" },
  { command: "tools", description: "Tool usage counts" },
  { command: "usage", description: "Where tokens went" },
  { command: "model", description: "Choose chat model" },
  { command: "effort", description: "Choose reasoning effort" },
  { command: "speed", description: "Choose model speed" },
  { command: "auth", description: "Authentication status" }
]);

export function createTelegramRestartHandler({ authorize, requestRestart, logger }: { authorize: (ctx: Context) => Promise<{ ok: boolean }>; requestRestart: (...args: any[]) => any; logger?: Logger }) {
  if (typeof authorize !== "function" || typeof requestRestart !== "function") {
    throw new Error("Telegram restart requires authorization and restart handoff functions");
  }

  let restartRequested = false;
  return async (ctx: Context) => {
    const auth = await authorize(ctx);
    if (!auth.ok) return;

    if (restartRequested) {
      await ctx.reply("An Arisa restart is already in progress.");
      return;
    }

    restartRequested = true;
    try {
      await ctx.reply("Arisa is restarting. I'll be back shortly.");
      const handoff = await requestRestart(ctx);
      logger?.log("telegram", `restart handed off to process ${handoff.pid}`);
    } catch (error) {
      restartRequested = false;
      logger?.error("telegram", `restart handoff failed: ${getErrorMessage(error)}`);
      await ctx.reply(`Arisa could not be restarted: ${getErrorMessage(error)}`);
    }
  };
}

function getTelegramCommand(ctx: Context) {
  const text = ctx.message?.text || "";
  const entity = ctx.message?.entities?.[0];
  if (entity?.type !== "bot_command" || entity.offset !== 0 || !text.startsWith("/")) return "";
  return text.slice(1, entity.length).split("@")[0].trim().toLowerCase();
}

export async function startTelegramTyping(ctx: PromptContext) {
  const options = ctx.message?.message_thread_id
    ? { message_thread_id: ctx.message.message_thread_id }
    : undefined;
  await ctx.api.sendChatAction(ctx.chat!.id, "typing", options).catch(() => {});
  const timer = setInterval(() => {
    ctx.api.sendChatAction(ctx.chat!.id, "typing", options).catch(() => {});
  }, 4000);
  return () => clearInterval(timer);
}

export async function ensureQueuedTelegramTyping(chatState: ChatState, ctx: PromptContext) {
  if (chatState.stopQueuedTyping) return;
  chatState.stopQueuedTyping = await startTelegramTyping(ctx);
}

async function withTyping<T>(ctx: PromptContext, work: () => Promise<T>) {
  const stopTyping = await startTelegramTyping(ctx);
  try {
    return await work();
  } finally {
    stopTyping();
  }
}

export { closeModelPicker } from "./model-callback.js";

export async function createTelegramBot({ config, artifactStore, toolRegistry, taskStore, agentManager, saveConfig, updateConfig, doctor, checkUpdates, updateCore, updateTools, requestRestart, logger }: {
  config: ArisaConfig;
  artifactStore: ArtifactStore;
  toolRegistry: ToolRegistry;
  taskStore: TaskStore;
  agentManager: AgentManager;
  saveConfig: (config: ArisaConfig) => Promise<void>;
  updateConfig: typeof import("../../core/config/config-store.js").updateConfig;
  doctor: () => ReturnType<typeof import("../../runtime/doctor.js").runDoctor>;
  checkUpdates: (chatId: ChatId) => Promise<Record<string, unknown>>;
  updateCore: (targetVersion: string) => ReturnType<typeof import("../../runtime/update-manager.js").installCoreUpdate>;
  updateTools: (chatId: import("../../core/types.js").ChatId) => ReturnType<typeof import("../../runtime/update-manager.js").updateOfficialTools>;
  requestRestart: (...args: any[]) => any;
  logger?: Logger;
}) {
  const resourceNotes = new ToolResourceNoteStore();
  const bot = new Bot(config.telegram.token);
  const perChatState = createChatStateStore();
  const sessionSeeds = new SessionSeedStore();
  const workspaceTopics = new WorkspaceTopicStore();
  const notifiedPromptErrors = new WeakSet();
  let taskTimer: NodeJS.Timeout | null = null;
  let privateTopicsEnabled = false;
  const { authorizeContext, contextRoute, registerRoute } = createTelegramWorkspaceController({
    config,
    api: bot.api,
    saveConfig,
    privateTopicsEnabled: () => privateTopicsEnabled
  });

  const requestRestartWithReceipt = async (ctx: Context, reason = "Telegram restart") => {
    const route = contextRoute(ctx);
    const receipt = await prepareRestartReceipt({
      transportChatId: route.transportChatId,
      threadId: route.threadId
    }, { reason });
    try {
      return await requestRestart();
    } catch (error) {
      await cancelRestartReceipt(receipt.id).catch(() => {});
      throw error;
    }
  };
  const handleRestartCommand = createTelegramRestartHandler({
    authorize: authorizeContext,
    requestRestart: (ctx: Context) => requestRestartWithReceipt(ctx, "Telegram /restart"),
    logger
  });
  const handleUpdateCallback = createTelegramUpdateCallbackHandler({
    authorize: authorizeContext,
    updateCore,
    updateTools,
    requestRestart: (ctx: Context) => requestRestartWithReceipt(ctx, "Telegram update restart"),
    logger
  });

  function chatKey(chatId: ChatId) {
    return String(chatId);
  }

  function wasPromptErrorNotified(error: unknown) {
    return error instanceof Error && notifiedPromptErrors.has(error);
  }

  function markPromptErrorNotified(error: unknown) {
    if (error instanceof Error) notifiedPromptErrors.add(error);
  }

  const authController = createTelegramAuthController({
    config,
    api: bot.api,
    agentManager,
    logger,
    markPromptErrorNotified
  });

  function getChatState(chatId: ChatId) {
    return perChatState.get(chatId);
  }

  const {
    getProviderModels,
    showModelPicker,
    showEffortPicker,
    showSpeedPicker,
    persistChatModel,
    persistChatEffort,
    persistChatSpeed
  } = createTelegramModelControls({ config, saveConfig, agentManager, contextRoute });

  function modelSelectionFor(chatId: ChatId) {
    const selection = config.pi.chatModels?.[chatKey(chatId)];
    return selection?.provider === config.pi.provider ? selection : null;
  }

  async function ensureWorkspaceTopicModelSelection(route: TelegramRoute) {
    if (!route.workspace || chatKey(route.sessionId) === chatKey(route.ownerChatId)) return;
    if (modelSelectionFor(route.sessionId)) return;
    const inherited = modelSelectionFor(route.scopeChatId) || modelSelectionFor(route.transportChatId);
    if (!inherited) return;
    config.pi.chatModels ||= {};
    config.pi.chatModels[chatKey(route.sessionId)] = {
      ...inherited,
      sessionRevision: 0
    };
    await saveConfig(config);
    logger?.log("telegram", `inherited model ${inherited.model} for workspace topic session ${route.sessionId}`);
  }

  const {
    createSessionBridge: createTelegramSessionBridge,
    createWorkspaceAccessGuard,
    installArtifactDeliveryHandler,
    sendTextReply,
    sentReplyRoute
  } = createTelegramSessionBridgeController({
    config,
    api: bot.api,
    agentManager,
    artifactStore,
    sessionSeeds,
    workspaceTopics,
    getChatState,
    buildTopicInitializationHandoff,
    logger
  });
  installArtifactDeliveryHandler();

  const {
    enqueueOrProcess,
    enqueuePrompt,
    handleNewCommand,
    stopReplyDraft
  } = createTelegramPromptController({
    config,
    api: bot.api,
    artifactStore,
    toolRegistry,
    agentManager,
    sessionSeeds,
    workspaceTopics,
    logger,
    contextRoute,
    getChatState,
    createTelegramSessionBridge,
    createWorkspaceAccessGuard,
    sendTextReply,
    authController,
    ensureWorkspaceTopicModelSelection,
    ensureQueuedTyping: ensureQueuedTelegramTyping,
    withTyping,
    resolveBusyMessageMode: resolveIncomingBusyMessageMode
  });

  async function migrateConfiguredReplyTopics() {
    const migratedGroups = await migrateLegacyReplyTopics(config, workspaceTopics);
    if (!migratedGroups) return;
    await saveConfig(config);
    logger?.log("telegram", `migrated configured reply topics for ${migratedGroups} workspace group(s)`);
  }

  async function sendStartupMessages() {
    let recovery = null;
    try {
      recovery = await loadWorkerRecoveryReport();
    } catch (error) {
      logger?.log("telegram", `worker recovery report load failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    let recoveryDelivered = false;
    for (const chatId of config.telegram.authorizedChatIds || []) {
      try {
        logger?.log("telegram", `sending startup message for chat ${chatId}`);
        const chatMeta = config.telegram.chatMeta[chatId] || {};
        await bot.api.sendMessage(chatId, recovery?.text || buildStartupMessage(chatMeta));
        if (recovery) recoveryDelivered = true;
      } catch (error) {
        logger?.log("telegram", `startup message failed for chat ${chatId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (recovery && recoveryDelivered) {
      await consumeWorkerRecoveryReport(recovery.report.id).catch((error) => {
        logger?.log("telegram", `worker recovery report cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
    try {
      const result = await deliverRestartReceipt((chatId, text, options) => bot.api.sendMessage(chatId, text, options));
      if (result) logger?.log("telegram", `delivered restart receipt ${result.receipt.id}`);
    } catch (error) {
      logger?.log("telegram", `restart receipt delivery failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function scheduleStartupMessages({ skipAgentStartupPrompts = false }: { skipAgentStartupPrompts?: boolean } = {}) {
    if (skipAgentStartupPrompts) {
      logger?.log("telegram", "skipping startup messages because Pi auth needs attention");
      return;
    }
    const timer = setTimeout(() => {
      sendStartupMessages().catch((error) => {
        logger?.log("telegram", `startup messages failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, 0);
    timer.unref?.();
  }

  async function enqueueAsyncPrompt({ chatId, prompt, label, route: taskRoute, timeoutMs, priority = "background", queueTtlMs = undefined, agentTaskExecution = null }: {
    chatId: ChatId;
    prompt: string;
    label: string;
    route: TaskRoute | null;
    timeoutMs: number;
    priority?: string;
    queueTtlMs?: number;
    agentTaskExecution?: TelegramRoute["agentTaskExecution"] | null;
  }) {
    let ctx: PromptContext = { chat: { id: chatId }, api: bot.api };
    const destination = taskRoute?.transport === "telegram" ? taskRoute.destination : null;
    if (destination?.chatId && destination?.threadId) {
      ctx = {
        chat: String(destination.chatId) === String(chatId)
          ? { id: destination.chatId, type: "private" }
          : { id: destination.chatId, type: "supergroup", is_forum: true },
        from: { id: chatId },
        message: { message_thread_id: destination.threadId },
        api: bot.api
      };
      const route = await resolveTelegramWorkspaceRoute({ config, api: bot.api, ctx, privateTopicsEnabled });
      if (!route.ok) throw new Error("Scheduled owner-workspace destination is unavailable.");
      registerRoute(ctx, route);
    }
    const route = {
      ...contextRoute(ctx),
      ...(agentTaskExecution ? { agentTaskExecution } : {})
    };
    registerRoute(ctx, route);
    const chatState = getChatState(route.sessionId);
    if (chatState.processing) await ensureQueuedTelegramTyping(chatState, ctx);
    let timer: NodeJS.Timeout | null = null;
    const execution = enqueuePrompt({
      chatId: route.sessionId,
      prompt,
      label,
      ctx,
      waitForExecution: true,
      turnPriority: priority,
      turnQueueTtlMs: queueTtlMs,
      onExecutionStart: ({ reject }) => {
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return;
        timer = setTimeout(() => {
          const error: ArisaError = new Error(`${label} exceeded its ${timeoutMs}ms execution deadline`);
          error.retryable = false;
          error.outcomeUncertain = true;
          reject(error);
          agentManager.abortSession(route.sessionId).catch((abortError) => {
            logger?.error("tasks", `${label} abort failed: ${getErrorMessage(abortError)}`);
          });
        }, timeoutMs);
        timer.unref?.();
      }
    });
    execution.then(
      () => { if (timer) clearTimeout(timer); },
      () => { if (timer) clearTimeout(timer); }
    );
    return execution;
  }

  const { dispatchDueTasks } = createTelegramTaskDispatcher({
    taskStore,
    sendMessage: (chatId: ChatId, text: string, options: Record<string, any>) => bot.api.sendMessage(chatId, text, options),
    enqueueAsyncPrompt,
    artifactStore,
    toolRegistry,
    resourceNotes,
    agentManager,
    taskTimeouts: config.tasks,
    logger
  });

  bot.catch((error) => {
    logger?.error("telegram", `bot error: ${error instanceof Error ? error.message : String(error)}`);
    console.error("Telegram bot error:", error);
  });

  bot.use(async (ctx, next) => {
    const stopped = (ctx.update as typeof ctx.update & { stopped_message_generation?: { chat: { id: number }; draft_id: number } }).stopped_message_generation;
    if (!stopped) return next();
    await stopReplyDraft({ chatId: stopped.chat.id, draftId: stopped.draft_id });
  });

  bot.command("start", async (ctx) => {
    const auth = await authorizeContext(ctx);
    if (!auth.ok) return;
    return ctx.reply(auth.firstTime ? "This chat is now authorized for Arisa." : "Arisa is ready.");
  });

  bot.command("new", async (ctx) => {
    const auth = await authorizeContext(ctx);
    if (!auth.ok) return;
    if (authController.getIssue()) {
      await ctx.reply(await authController.buildBlockedMessage(ctx.chat!.id));
      return;
    }
    await handleNewCommand(ctx);
  });

  bot.command("restart", handleRestartCommand);

  bot.command("doctor", async (ctx) => {
    const auth = await authorizeContext(ctx);
    if (!auth.ok) return;
    const pending = await ctx.reply(renderTelegramHtml("```text\nRunning Arisa Doctor…\n```"), { parse_mode: "HTML" });
    try {
      await ctx.api.editMessageText(
        ctx.chat!.id,
        pending.message_id,
        renderTelegramHtml(formatDoctorReport(await doctor())),
        { parse_mode: "HTML" }
      );
    } catch (error) {
      logger?.error("doctor", `doctor command failed: ${getErrorMessage(error)}`);
      await ctx.api.editMessageText(ctx.chat!.id, pending.message_id, `Arisa Doctor failed: ${getErrorMessage(error)}`);
    }
  });

  bot.command("update", async (ctx) => {
    const auth = await authorizeContext(ctx);
    if (!auth.ok) return;
    const pending = await ctx.reply(renderTelegramHtml("```text\nChecking Arisa and official tool updates…\n```"), { parse_mode: "HTML" });
    try {
      const report = await checkUpdates(contextRoute(ctx).scopeChatId);
      const picker = buildUpdatePicker(report);
      await ctx.api.editMessageText(
        ctx.chat!.id,
        pending.message_id,
        renderTelegramHtml(formatUpdateReport(report)),
        { parse_mode: "HTML", reply_markup: picker.replyMarkup }
      );
    } catch (error) {
      logger?.error("update", `update check failed: ${getErrorMessage(error)}`);
      await ctx.api.editMessageText(ctx.chat!.id, pending.message_id, `Arisa update check failed: ${getErrorMessage(error)}`);
    }
  });

  bot.command("tools", createTelegramToolsCommandHandler({
    authorize: authorizeContext,
    contextRoute,
    toolRegistry,
    withTyping,
    logger
  }));

  bot.command("usage", createTelegramUsageCommandHandler({
    authorize: authorizeContext,
    contextRoute,
    agentManager,
    config,
    logger
  }));

  bot.command("model", async (ctx) => {
    const auth = await authorizeContext(ctx);
    if (!auth.ok) return;
    await showModelPicker(ctx);
  });

  bot.command("effort", async (ctx) => {
    const auth = await authorizeContext(ctx);
    if (!auth.ok) return;
    await showEffortPicker(ctx);
  });

  bot.command("speed", async (ctx) => {
    const auth = await authorizeContext(ctx);
    if (!auth.ok) return;
    await showSpeedPicker(ctx);
  });

  bot.command("auth", (ctx) => authController.handleCommand(ctx, {
    authorize: authorizeContext,
    withTyping
  }));

  const handleModelCallback = createTelegramModelCallbackHandler({
    config,
    authorizeContext,
    contextRoute,
    getChatState,
    getProviderModels,
    showModelPicker,
    showEffortPicker,
    persistChatModel,
    persistChatEffort,
    persistChatSpeed,
    logger
  });

  bot.on("callback_query:data", async (ctx, next) => {
    if (await handleUpdateCallback(ctx)) return;
    return handleModelCallback(ctx, next);
  });

  bot.on("message_reaction", async (ctx) => {
    const reaction = ctx.messageReaction;
    const transportChatId = reaction.chat.id;
    const route = sentReplyRoute(transportChatId, reaction.message_id);
    let reactionCtx = null;
    if (route) {
      const accessOpen = await createWorkspaceAccessGuard(route)().then(() => true, () => false);
      if (!accessOpen || !(config.telegram.authorizedChatIds || []).includes(route.ownerChatId)) return;
      reactionCtx = {
        chat: { id: transportChatId },
        message: route.threadId ? { message_thread_id: route.threadId } : undefined,
        api: bot.api
      };
      registerRoute(reactionCtx, route);
    } else {
      const auth = await authorizeChat({ config, chatId: transportChatId, saveConfig });
      if (!auth.ok) return;
    }
    if (authController.getIssue()) return;

    const chatId = route ? route.sessionId : transportChatId;
    const reactedMessageText = getChatState(chatId).assistantMessages.get(reaction.message_id) || "";
    const prompt = buildReactionPrompt({ reaction, reactedMessageText });
    enqueuePrompt({
      chatId,
      prompt,
      label: `reaction to message ${reaction.message_id}`,
      busyMessageMode: "queue",
      ctx: reactionCtx
    }).catch((error) => {
      getChatState(chatId).processing = false;
      logger?.error("telegram", `reaction handling failed for chat ${chatId}: ${getErrorMessage(error)}`);
    });
  });

  bot.on("message", async (ctx) => {
    const auth = await authorizeContext(ctx);
    if (!auth.ok) return;
    await workspaceTopics.observeMessage(contextRoute(ctx), ctx.message).catch((error) => {
      logger?.error("telegram", `workspace topic observation failed: ${getErrorMessage(error)}`);
    });
    if (!isProcessableTelegramMessage(ctx.message)) return;

    const command = getTelegramCommand(ctx);
    if (command) return;

    if (await authController.submitRenewalInput(ctx)) return;

    if (authController.getIssue()) {
      await ctx.reply(await authController.buildBlockedMessage(ctx.chat!.id));
      return;
    }

    // grammY long polling awaits each middleware. Keep prompt execution in the background so
    // the next Telegram update can reach the active session as a steer or queued message.
    enqueueOrProcess(ctx).catch(async (error) => {
      const chatState = getChatState(contextRoute(ctx).sessionId);
      chatState.processing = false;
      if (wasPromptErrorNotified(error)) return;
      const issue = getPiAuthIssue(error);
      await ctx.reply(issue
        ? await buildPiAuthTelegramMessage({ config, chatId: ctx.chat!.id, issue })
        : getErrorMessage(error));
    });
  });

  return {
    async start({ skipAgentStartupPrompts = false }: { skipAgentStartupPrompts?: boolean } = {}) {
      config.telegram.chatMeta ||= {};
      await migrateConfiguredReplyTopics();
      await bot.init();
      privateTopicsEnabled = bot.botInfo.has_topics_enabled === true;
      logger?.log("telegram", `private chat topics ${privateTopicsEnabled ? "enabled" : "disabled"}`);
      await bot.api.setMyCommands(telegramCommands);
      if (!taskTimer) {
        taskTimer = setInterval(() => {
          dispatchDueTasks().catch((error) => {
            logger?.error("tasks", `dispatch failed: ${error instanceof Error ? error.message : String(error)}`);
          });
        }, 1000);
        taskTimer.unref();
      }
      await bot.api.deleteWebhook({ drop_pending_updates: true });
      logger?.log("telegram", "bot polling started");
      scheduleStartupMessages({ skipAgentStartupPrompts });
      await bot.start({ allowed_updates: ["message", "callback_query", "message_reaction", "stopped_message_generation"] as NonNullable<Parameters<typeof bot.start>[0]>["allowed_updates"] });
    },

    async stop() {
      if (taskTimer) clearInterval(taskTimer);
      taskTimer = null;
      try {
        bot.stop();
      } catch {}
    },

    async notifyPiAuthIssue(error: unknown) {
      let notified = false;
      for (const chatId of config.telegram.authorizedChatIds || []) {
        notified = await authController.notifyIssueIfNeeded(chatId, error) || notified;
      }
      return notified;
    }
  };
}
