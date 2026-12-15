import type { PiModel } from "../types.js";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { piAuthFile } from "../../platform/paths.js";

function compareText(a: string, b: string) {
  return a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
}

export async function createPiRuntime({ provider, apiKey }: { provider?: string; apiKey?: string } = {}) {
  const runtime = await ModelRuntime.create({ authPath: piAuthFile });
  if (provider && apiKey) {
    await runtime.setRuntimeApiKey(provider, apiKey);
  }
  return runtime;
}

export function hasProviderAuth(provider: string, runtime: ModelRuntime) {
  return runtime.getProviderAuthStatus(provider).configured;
}

export function supportsProviderOAuth(provider: string, runtime: ModelRuntime) {
  return Boolean(runtime.getProvider(provider)?.auth.oauth);
}

export function listPiProviders(runtime: ModelRuntime) {
  const counts = new Map<string, number>();
  for (const model of runtime.getModels()) {
    counts.set(model.provider, (counts.get(model.provider) || 0) + 1);
  }

  return [...counts.keys()]
    .map((provider) => ({
      provider,
      authConfigured: hasProviderAuth(provider, runtime),
      supportsOAuth: supportsProviderOAuth(provider, runtime),
      modelCount: counts.get(provider) || 0
    }))
    .sort((a, b) => {
      if (a.authConfigured !== b.authConfigured) return a.authConfigured ? -1 : 1;
      if (a.supportsOAuth !== b.supportsOAuth) return a.supportsOAuth ? -1 : 1;
      return compareText(a.provider, b.provider);
    });
}

export function listProviderModels(provider: string, runtime: ModelRuntime) {
  return [...runtime.getModels(provider)]
    .sort((a, b) => compareText(a.name || a.id, b.name || b.id));
}

export function formatPiModelOption(model: PiModel) {
  const capabilities = [
    model.reasoning ? "reasoning" : null,
    model.input?.includes("image") ? "image" : null
  ].filter(Boolean).join(", ");
  return capabilities ? `${model.id} [${capabilities}]` : model.id;
}

type ThinkingLevel = import("@earendil-works/pi-coding-agent").AgentSession["thinkingLevel"];
/** Mirrors @earendil-works/pi-ai getSupportedThinkingLevels for the active model. */
const EXTENDED_THINKING_LEVELS: readonly ThinkingLevel[] = Object.freeze([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
]);

export function listModelThinkingLevels(model?: PiModel): ThinkingLevel[] {
  if (!model?.reasoning) return ["off"];
  return EXTENDED_THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== undefined;
    return true;
  });
}

export function clampModelThinkingLevel(model: PiModel | undefined, level: string): ThinkingLevel {
  const availableLevels = listModelThinkingLevels(model);
  if (availableLevels.includes(level as ThinkingLevel)) return level as ThinkingLevel;
  const requestedIndex = EXTENDED_THINKING_LEVELS.indexOf(level as ThinkingLevel);
  if (requestedIndex === -1) return availableLevels[0] ?? "off";
  for (let i = requestedIndex; i < EXTENDED_THINKING_LEVELS.length; i++) {
    const candidate = EXTENDED_THINKING_LEVELS[i];
    if (availableLevels.includes(candidate)) return candidate;
  }
  for (let i = requestedIndex - 1; i >= 0; i--) {
    const candidate = EXTENDED_THINKING_LEVELS[i];
    if (availableLevels.includes(candidate)) return candidate;
  }
  return availableLevels[0] ?? "off";
}

export function modelSupportsThinking(model: PiModel) {
  return listModelThinkingLevels(model).some((level) => level !== "off");
}
