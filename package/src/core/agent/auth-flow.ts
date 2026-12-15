import type { ArisaConfig } from "../config/config-defaults.js";
import type { ChatId } from "../types.js";
import { createPiRuntime, hasProviderAuth, supportsProviderOAuth } from "./pi-runtime.js";
import { resolveChatModelSelection } from "./model-selection.js";

const authInvalidatedPatterns = [
  /authentication token has been invalidated/i,
  /token (?:has been )?invalidated/i,
  /try signing in again/i,
  /auth(?:entication)? token (?:is |has (?:been )?)?(?:expired|revoked|invalid)/i
];

const missingAuthPatterns = [
  /no auth found/i,
  /no api key(?: found)? for/i,
  /auth(?:entication)? .*missing/i
];

export function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function getPiAuthIssue(error: unknown) {
  const message = getErrorMessage(error);
  if (!message) return null;

  if (authInvalidatedPatterns.some((pattern) => pattern.test(message))) {
    return { kind: "invalidated-token", message };
  }

  if (missingAuthPatterns.some((pattern) => pattern.test(message))) {
    return { kind: "missing-auth", message };
  }

  return null;
}

const quotaLimitPattern = /usage limit|quota|rate[ _-]?limit|too many requests|insufficient[_ ]credits|credits? (?:exhausted|depleted)/i;

export function isPiQuotaLimitError(error: unknown) {
  return quotaLimitPattern.test(getErrorMessage(error));
}

export function buildPiRequestFailureMessage(error: unknown) {
  const message = getErrorMessage(error);
  const title = isPiQuotaLimitError(error)
    ? "The provider's usage quota or request limit was reached. Retry when capacity is available; signing in again does not restore quota."
    : "Pi request could not be completed. This does not establish an authentication failure.";
  return `${title}\nDetails: ${message}`;
}

export async function getPiAuthStatus(config: ArisaConfig, chatId: ChatId | null = null) {
  const runtime = await createPiRuntime({
    provider: config.pi.provider,
    apiKey: config.pi.apiKey
  });
  const modelSelection = chatId == null
    ? { provider: config.pi.provider, model: config.pi.model }
    : resolveChatModelSelection(config, chatId);

  return {
    provider: modelSelection.provider,
    model: modelSelection.model,
    hasApiKey: Boolean(config.pi.apiKey),
    hasStoredAuth: hasProviderAuth(config.pi.provider, runtime),
    supportsOAuth: supportsProviderOAuth(config.pi.provider, runtime)
  };
}

export async function buildPiAuthTelegramMessage({ config, chatId = null, issue = null, verified = false }: {
  config: ArisaConfig;
  chatId?: ChatId | null;
  issue?: Record<string, any> | null;
  verified?: boolean;
}) {
  const status = await getPiAuthStatus(config, chatId);
  let title = `Pi authentication status for ${status.provider}/${status.model}.`;
  if (issue) {
    title = `Pi authentication needs attention for ${status.provider}/${status.model}.`;
  } else if (verified) {
    title = `Pi authentication is working for ${status.provider}/${status.model}.`;
  }
  const lines = [title];

  if (issue?.kind === "invalidated-token") {
    lines.push("The provider says the current authentication token was invalidated.");
  } else if (issue?.kind === "missing-auth") {
    lines.push("Arisa could not find usable authentication for this provider.");
  } else if (issue?.kind === "validation-failed") {
    lines.push("Arisa could not validate the current Pi authentication.");
  } else if (verified) {
    lines.push(status.hasApiKey
      ? "The configured Pi API key was accepted by the provider."
      : "The stored auth was accepted by the provider.");
  } else {
    lines.push(`Stored auth record: ${status.hasStoredAuth ? "detected" : "not detected"}.`);
    lines.push("This only checks whether credentials are stored, not whether the provider will accept them.");
  }

  if (issue?.message) {
    lines.push(`Details: ${issue.message}`);
  }

  if (verified) {
    lines.push("No action needed.");
  } else if (!issue) {
    lines.push("Run /auth to validate these credentials against the provider.");
  } else if (status.hasApiKey) {
    lines.push("A Pi API key is configured, but the provider rejected the current request. Update the key and restart Arisa.");
  } else if (status.supportsOAuth) {
    lines.push("Run /auth here in Telegram to renew the Pi login.");
  } else {
    lines.push("This provider needs a Pi API key. Re-run `arisa --bootstrap`, provide a key, and restart Arisa.");
  }

  return lines.join("\n");
}

export async function buildPiAuthRecoveryBlockedMessage({ config, chatId = null, issue = null, renewalActive = false }: {
  config: ArisaConfig;
  chatId?: ChatId | null;
  issue?: Record<string, any> | null;
  renewalActive?: boolean;
}) {
  const status = await getPiAuthStatus(config, chatId);
  const lines = [
    `Pi authentication is not ready for ${status.provider}/${status.model}.`,
    "I did not send your message to the agent."
  ];

  if (issue?.message) {
    lines.push(`Details: ${issue.message}`);
  }

  lines.push(renewalActive
    ? "A Pi login is already in progress. Paste the redirect URL or code here when the provider gives it to you."
    : "Send /auth to start Pi login from Telegram.");

  return lines.join("\n");
}
