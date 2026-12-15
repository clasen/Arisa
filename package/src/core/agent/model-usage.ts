import type { ArisaConfig } from "../config/config-defaults.js";
import type { ArisaError, ChatId, Logger } from "../types.js";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { getChatModelUsageFile } from "../../platform/paths.js";

function assertPositiveInteger(value: number, name: string) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid pi.usage.${name}: ${String(value)}`);
  }
  return value;
}

async function readRuns(file: string): Promise<UsageRun[]> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return parsed?.version === 1 && Array.isArray(parsed.runs) ? parsed.runs : [];
  } catch (error) {
    if ((error as ArisaError)?.code === "ENOENT") return [];
    throw error;
  }
}

async function writeRuns(file: string, runs: UsageRun[]) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ version: 1, runs })}\n`, "utf8");
  await rename(temporary, file);
}

export type UsageTrigger = { kind: string; detail: string };
export interface UsageRun extends UsageTrigger {
  at: string;
  model: string;
  speed: number;
  modelCalls: number;
  input: number;
  cacheRead: number;
  output: number;
}

// Per-chat record of what each agent run cost. Runs older than the window are dropped on write.
export class ModelUsageStore {
  resolveFile;
  now;
  queues;
  windowMs!: number;

  constructor({ config, resolveFile = getChatModelUsageFile, now = Date.now }: { config: ArisaConfig["pi"]["usage"]; resolveFile?: typeof getChatModelUsageFile; now?: () => number }) {
    this.resolveFile = resolveFile;
    this.now = now;
    this.queues = new Map<string, Promise<void>>();
    this.setConfig(config);
  }

  setConfig(config: ArisaConfig["pi"]["usage"]) {
    this.windowMs = assertPositiveInteger(config?.windowMs, "windowMs");
  }

  recent(runs: UsageRun[]) {
    const since = this.now() - this.windowMs;
    return runs.filter((run) => Date.parse(run.at) >= since);
  }

  async record(chatId: ChatId, run: UsageRun) {
    const key = String(chatId);
    const previous = this.queues.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
      const file = this.resolveFile(chatId);
      await writeRuns(file, [...this.recent(await readRuns(file)), run]);
    });
    this.queues.set(key, current);
    try {
      await current;
    } finally {
      if (this.queues.get(key) === current) this.queues.delete(key);
    }
  }

  async list(chatId: ChatId) {
    await (this.queues.get(String(chatId)) || Promise.resolve()).catch(() => {});
    return this.recent(await readRuns(this.resolveFile(chatId)));
  }
}

// Default trigger description for callers that do not know the transport's prompt formats.
export function describePromptByFirstLine(prompt: string) {
  return { kind: "other", detail: String(prompt || "").split("\n", 1)[0].trim() };
}

function messageText(message: Record<string, any>) {
  if (typeof message?.content === "string") return message.content;
  if (!Array.isArray(message?.content)) return "";
  return message.content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("");
}

// Records one usage run per agent run of the session: what triggered it and what its model calls cost.
// A fixed `trigger` names runs whose prompt does not describe them, such as delegated tasks.
export function trackModelUsage(session: AgentSession, { store, chatId, getSpeed, describePrompt, trigger = null, now = Date.now, logger }: {
  store: ModelUsageStore;
  chatId: ChatId;
  getSpeed: () => number;
  describePrompt: typeof describePromptByFirstLine;
  trigger?: UsageTrigger | null;
  now?: () => number;
  logger?: Logger;
}) {
  let lastTrigger = trigger;
  let run: UsageRun | null = null;
  const flush = () => {
    const finished = run;
    run = null;
    if (!finished?.modelCalls) return;
    store.record(chatId, finished).catch((error) => {
      logger?.error?.("agent", `could not record model usage for chat ${chatId}: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  const open = (source: UsageTrigger): UsageRun => {
    return {
      at: new Date(now()).toISOString(),
      kind: source.kind,
      detail: source.detail,
      model: "",
      speed: 1,
      modelCalls: 0,
      input: 0,
      cacheRead: 0,
      output: 0
    };
  };
  return session.subscribe((event) => {
    if (event.type === "agent_end") {
      flush();
      return;
    }
    if (event.type !== "message_end") return;
    if (event.message?.role === "user") {
      if (run) return;
      lastTrigger = trigger || describePrompt(messageText(event.message));
      run = open(lastTrigger);
      return;
    }
    if (event.message?.role !== "assistant") return;
    if (!run) {
      if (!lastTrigger) return;
      run = open(lastTrigger);
    }
    const usage = event.message.usage || {};
    run.model = event.message.model || run.model;
    run.speed = getSpeed();
    run.modelCalls += 1;
    run.input += usage.input || 0;
    run.cacheRead += usage.cacheRead || 0;
    run.output += usage.output || 0;
  });
}
