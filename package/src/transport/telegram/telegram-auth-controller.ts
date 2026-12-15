import type { ArisaConfig } from "../../core/config/config-defaults.js";
import type { ChatId, Logger } from "../../core/types.js";
import type { Api, Context } from "grammy";
import type { AgentManager } from "../../core/agent/agent-manager.js";
import {
  buildPiAuthRecoveryBlockedMessage,
  buildPiAuthTelegramMessage,
  buildPiRequestFailureMessage,
  getErrorMessage,
  getPiAuthIssue,
  getPiAuthStatus
} from "../../core/agent/auth-flow.js";
import { createPiOAuthLogin } from "../../core/agent/pi-auth-login.js";
import { buildDeviceCodeTelegramMessage } from "./device-code-message.js";
import { getIncomingMessageText } from "./prompt-builders.js";

function chatKey(chatId: ChatId) {
  return String(chatId);
}

export function selectTelegramLoginOption(options: Record<string, any>[] = []) {
  return options.find((option) => /device/i.test(`${option.id} ${option.label}`))
    || options.find((option) => /browser|oauth|web/i.test(`${option.id} ${option.label}`))
    || options[0]
    || null;
}

export function createTelegramAuthController({
  config,
  api,
  agentManager,
  logger,
  markPromptErrorNotified = () => {}
}: {
  config: ArisaConfig;
  api: Api;
  agentManager: AgentManager;
  logger?: Logger;
  markPromptErrorNotified?: (error: unknown) => void;
}) {
  const renewals = new Map();
  let issue: ReturnType<typeof getPiAuthIssue> = null;

  function rememberIssue(error: unknown) {
    const detected = getPiAuthIssue(error);
    if (detected) issue = detected;
    return detected;
  }

  function rememberValidationFailure(error: unknown) {
    // Quota, network and server failures must never latch the Telegram auth gate.
    issue = getPiAuthIssue(error);
    return issue;
  }

  async function buildValidationFailureMessage(chatId: ChatId, error: unknown) {
    const detected = rememberValidationFailure(error);
    return detected
      ? buildPiAuthTelegramMessage({ config, chatId, issue: detected })
      : buildPiRequestFailureMessage(error);
  }

  async function notifyIssueIfNeeded(chatId: ChatId, error: unknown) {
    const detected = rememberIssue(error);
    if (!detected) return false;

    try {
      await api.sendMessage(chatId, await buildPiAuthTelegramMessage({ config, chatId, issue: detected }));
      markPromptErrorNotified(error);
      return true;
    } catch (notifyError) {
      logger?.error("telegram", `auth issue notice failed for chat ${chatId}: ${getErrorMessage(notifyError)}`);
      return false;
    }
  }

  async function finishRenewal(chatId: ChatId, renewal: Record<string, any>) {
    try {
      await renewal.promise;
      issue = null;
      agentManager.clearSessionCache(chatId);
      await agentManager.validateAgent();
      logger?.log("telegram", `Pi auth renewal completed for chat ${chatId}`);
      await api.sendMessage(chatId, await buildPiAuthTelegramMessage({ config, chatId, verified: true }));
    } catch (error) {
      logger?.error("telegram", `Pi auth renewal or validation failed for chat ${chatId}: ${getErrorMessage(error)}`);
      await api.sendMessage(chatId, await buildValidationFailureMessage(chatId, error)).catch((notifyError) => {
        logger?.error("telegram", `auth renewal failure notice failed for chat ${chatId}: ${getErrorMessage(notifyError)}`);
      });
    } finally {
      renewals.delete(chatKey(chatId));
    }
  }

  async function startRenewal(chatId: ChatId) {
    const key = chatKey(chatId);
    const existing = renewals.get(key);
    if (existing) return { started: false, renewal: existing };

    const renewal = createPiOAuthLogin({
      provider: config.pi.provider,
      onSelect: async ({ message, options }: { message: string; options: Record<string, any>[] }) => {
        const selected = selectTelegramLoginOption(options);
        if (!selected) return undefined;
        logger?.log("telegram", `Pi auth option for chat ${chatId}: ${selected.id}`);
        await api.sendMessage(chatId, `${message}\nUsing: ${selected.label || selected.id}`);
        return selected.id;
      },
      onAuth: async ({ url, instructions }: { url: string; instructions: string }) => {
        await api.sendMessage(chatId, [
          instructions || "Open this URL to continue Pi authentication:",
          url,
          "After login, paste the full redirect URL back here."
        ].join("\n"));
      },
      onDeviceCode: async ({ userCode, verificationUri, expiresInSeconds }: { userCode: string; verificationUri: string; expiresInSeconds: number }) => {
        const payload = buildDeviceCodeTelegramMessage({ userCode, verificationUri, expiresInSeconds });
        const { text, ...options } = payload;
        await api.sendMessage(chatId, text, options);
      },
      onPrompt: async ({ message, controller }: { message: string; controller: Record<string, any> }) => {
        await api.sendMessage(chatId, `${message}\nReply here with the value.`);
        return controller.waitForManualCode();
      },
      onProgress: (message: string) => {
        if (message) logger?.log("telegram", `Pi auth progress for chat ${chatId}: ${message}`);
      }
    });

    renewals.set(key, renewal);
    finishRenewal(chatId, renewal);
    return { started: true, renewal };
  }

  async function submitRenewalInput(ctx: Context) {
    const renewal = renewals.get(chatKey(ctx.chat!.id));
    const text = getIncomingMessageText(ctx.message).trim();
    if (!renewal || !renewal.manualInputRequested || !text) return false;
    if (!renewal.submitManualCode(text)) return false;
    await ctx.reply("Got it. Finishing Pi login now...");
    return true;
  }

  function buildBlockedMessage(chatId: ChatId) {
    return buildPiAuthRecoveryBlockedMessage({
      config,
      chatId,
      issue,
      renewalActive: renewals.has(chatKey(chatId))
    });
  }

  async function handleCommand(ctx: Context, { authorize, withTyping }: { authorize: (ctx: Context) => Promise<{ ok: boolean }>; withTyping: <T>(ctx: Context, work: () => Promise<T>) => Promise<T> }) {
    const authorization = await authorize(ctx);
    if (!authorization.ok) return;

    const status = await getPiAuthStatus(config, ctx.chat!.id);
    const canValidateStoredAuth = status.hasStoredAuth && !issue && !renewals.has(chatKey(ctx.chat!.id));
    // A stored OAuth login may still be valid even when the provider has no quota.
    if (status.hasApiKey || !status.supportsOAuth || canValidateStoredAuth) {
      await withTyping(ctx, async () => {
        try {
          await agentManager.validateAgent();
          agentManager.clearSessionCache(ctx.chat!.id);
          issue = null;
          await ctx.reply(await buildPiAuthTelegramMessage({ config, chatId: ctx.chat!.id, verified: true }));
        } catch (error) {
          await ctx.reply(await buildValidationFailureMessage(ctx.chat!.id, error));
        }
      });
      return;
    }

    try {
      const { started } = await startRenewal(ctx.chat!.id);
      await ctx.reply(started
        ? "Starting Pi login from Telegram..."
        : "Pi login is already in progress. Paste the redirect URL or code here when you have it.");
    } catch (error) {
      await ctx.reply(await buildValidationFailureMessage(ctx.chat!.id, error));
    }
  }

  return {
    buildBlockedMessage,
    getIssue: () => issue,
    handleCommand,
    hasActiveRenewal: (chatId: ChatId) => renewals.has(chatKey(chatId)),
    notifyIssueIfNeeded,
    rememberIssue,
    startRenewal,
    submitRenewalInput
  };
}
