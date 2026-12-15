import type { PiModel } from "../../core/types.js";
import { formatPiModelOption } from "../../core/agent/pi-runtime.js";
import { buildPagedInlineKeyboard } from "./paged-inline-keyboard.js";

export function reverseModelOrder(models: PiModel[]) {
  return [...models].reverse();
}

export function parseModelPickerAction(data?: string) {
  if (data === "noop:page") return { type: "noop" as const, value: null };
  const match = /^(model|model-page):(\d+)$/.exec(String(data || ""));
  if (!match) return null;
  return {
    type: match[1] === "model" ? "select" as const : "page" as const,
    value: Number(match[2])
  };
}

export function parseEffortPickerAction(data?: string) {
  if (data === "noop:page") return { type: "noop" as const, value: null };
  const modelEffort = /^model-effort:(\d+):([a-z]+)$/.exec(String(data || ""));
  if (modelEffort) {
    return {
      type: "model-effort" as const,
      modelIndex: Number(modelEffort[1]),
      level: modelEffort[2]
    };
  }
  const effort = /^effort:([a-z]+)$/.exec(String(data || ""));
  if (effort) {
    return {
      type: "effort" as const,
      level: effort[1]
    };
  }
  return null;
}

export function parseSpeedPickerAction(data?: string) {
  if (data === "noop:page") return { type: "noop" as const, value: null };
  const speed = /^speed:(1(?:\.5)?|2)$/.exec(String(data || ""));
  return speed ? { type: "speed" as const, speed: Number(speed[1]) } : null;
}

export function buildModelPicker({ provider, models, selectedModelId, selectedThinkingLevel, selectedSpeed, page, pageSize }: {
  provider: string;
  models: PiModel[];
  selectedModelId: string;
  selectedThinkingLevel: string;
  selectedSpeed: number;
  page: number;
  pageSize: number;
}) {
  if (!models.length) {
    throw new Error(`No models available for provider ${provider}`);
  }
  const items = models.map((model) => ({
    text: `${model.id === selectedModelId ? "✓ " : ""}${formatPiModelOption(model)}`
  }));
  const effortLine = selectedThinkingLevel ? `\nEffort: ${selectedThinkingLevel}` : "";
  const speedLine = selectedSpeed ? `\nSpeed: ${selectedSpeed.toFixed(1)}x` : "";
  return {
    text: `Current model: ${provider}/${selectedModelId}${effortLine}${speedLine}\nSelect a model for this chat:`,
    replyMarkup: buildPagedInlineKeyboard("model", items, { page, pageSize })
  };
}

export function buildSpeedPicker({ provider, modelId, speeds, selectedSpeed }: { provider: string; modelId: string; speeds: readonly number[]; selectedSpeed: number }) {
  if (!speeds.length) {
    throw new Error(`No speed levels available for ${provider}/${modelId}`);
  }
  return {
    text: `Current model: ${provider}/${modelId}\nSelect speed for this chat:`,
    replyMarkup: {
      inline_keyboard: speeds.map((speed) => ([{
        text: `${speed === selectedSpeed ? "✓ " : ""}${speed.toFixed(1)}x`,
        callback_data: `speed:${speed}`
      }]))
    }
  };
}

export function buildEffortPicker({
  provider,
  modelId,
  levels,
  selectedThinkingLevel,
  modelIndex
}: {
  provider: string;
  modelId: string;
  levels: readonly string[];
  selectedThinkingLevel: string;
  modelIndex?: number;
}) {
  if (!levels.length) {
    throw new Error(`No effort levels available for ${provider}/${modelId}`);
  }
  const rows = levels.map((level) => ([{
    text: `${level === selectedThinkingLevel ? "✓ " : ""}${level}`,
    callback_data: modelIndex == null ? `effort:${level}` : `model-effort:${modelIndex}:${level}`
  }]));
  const scope = modelIndex == null
    ? `Current model: ${provider}/${modelId}\nSelect effort for this chat:`
    : `Model: ${provider}/${modelId}\nSelect effort:`;
  return {
    text: scope,
    replyMarkup: { inline_keyboard: rows }
  };
}
