import type { ArisaConfig } from "../../core/config/config-defaults.js";
import type { ChatId, PromptContext } from "../../core/types.js";

type PromptResult = { status: string };
export type OnExecutionStart = (receipt: {
  resolve(result: PromptResult): void;
  reject(error: unknown): void;
  promise: Promise<PromptResult>;
}) => void;
export type PromptReceipt = ReturnType<typeof createPromptExecutionReceipt>;

export interface ChatState {
  processing: boolean;
  pendingPrompts: string[];
  pendingPromptContexts: (PromptContext | null)[];
  pendingPromptReceipts: (PromptReceipt | null)[];
  pendingPromptCoalescible: boolean[];
  continueAfterClose: boolean;
  historyRevision: number;
  beforeNextPrompt: Promise<unknown> | null;
  activeSession: import("@earendil-works/pi-coding-agent").AgentSession | null;
  activeRoute?: import("../../core/types.js").TelegramRoute | null;
  assistantMessages: Map<number, string>;
  stopQueuedTyping: (() => void) | null;
}

export function createChatStateStore() {
  const states = new Map<string, ChatState>();

  function reset(chatId: ChatId) {
    const state: ChatState = {
      processing: false,
      pendingPrompts: [],
      pendingPromptContexts: [],
      pendingPromptReceipts: [],
      pendingPromptCoalescible: [],
      continueAfterClose: false,
      historyRevision: 0,
      beforeNextPrompt: null,
      activeSession: null,
      assistantMessages: new Map(),
      stopQueuedTyping: null
    };
    states.set(String(chatId), state);
    return state;
  }

  return {
    get(chatId: ChatId) {
      const key = String(chatId);
      return states.get(key) || reset(key);
    },
    reset
  };
}

export function createPromptExecutionReceipt(onStart: OnExecutionStart | null = null, metadata: { priority?: string; label?: string; queueTtlMs?: number; deferStart?: boolean } = {}) {
  let resolve!: (result: PromptResult) => void;
  let reject!: (error: unknown) => void;
  let started = false;
  const promise = new Promise<PromptResult>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return {
    promise,
    resolve,
    reject,
    priority: metadata.priority || "background",
    label: String(metadata.label || "scheduled agent turn"),
    queueTtlMs: metadata.queueTtlMs,
    deferStart: metadata.deferStart === true,
    start() {
      if (started) return;
      started = true;
      onStart?.({ resolve, reject, promise });
    }
  };
}

function rejectQueuedReceipts(chatState: ChatState, error: unknown) {
  for (const receipt of chatState.pendingPromptReceipts || []) receipt?.reject(error);
}

const COALESCED_PROMPT_SEPARATOR = "\n\n--- next direct message ---\n\n";

function coalesceLastQueuedPrompt(chatState: ChatState, prompt: string, ctx: PromptContext | null) {
  const coalescible = chatState.pendingPromptCoalescible ||= [];
  const index = chatState.pendingPrompts.length - 1;
  if (index < 0 || !coalescible[index]) return false;
  chatState.pendingPrompts[index] += `${COALESCED_PROMPT_SEPARATOR}${prompt}`;
  (chatState.pendingPromptContexts ||= [])[index] = ctx;
  return true;
}

export function queueChatPrompt(chatState: ChatState, prompt: string, {
  replace = false,
  ctx = null,
  receipt = null,
  coalescible = false
}: {
  replace?: boolean;
  ctx?: PromptContext | null;
  receipt?: PromptReceipt | null;
  coalescible?: boolean;
} = {}) {
  chatState.pendingPromptContexts ||= [];
  chatState.pendingPromptReceipts ||= [];
  chatState.pendingPromptCoalescible ||= [];
  if (replace) {
    rejectQueuedReceipts(chatState, Object.assign(new Error("Queued prompt was superseded"), { code: "PROMPT_SUPERSEDED" }));
    chatState.pendingPrompts = [];
    chatState.pendingPromptContexts = [];
    chatState.pendingPromptReceipts = [];
    chatState.pendingPromptCoalescible = [];
  }
  chatState.pendingPrompts.push(prompt);
  chatState.pendingPromptContexts.push(ctx);
  chatState.pendingPromptReceipts.push(receipt);
  chatState.pendingPromptCoalescible.push(coalescible);
}

function takeQueuedPrompt(chatState: ChatState) {
  (chatState.pendingPromptCoalescible ||= []).shift();
  return {
    prompt: chatState.pendingPrompts.shift() || "",
    ctx: (chatState.pendingPromptContexts ||= []).shift() || null,
    receipt: (chatState.pendingPromptReceipts ||= []).shift() || null
  };
}

export function resolveTelegramBusyMessageMode(config: ArisaConfig, chatId: ChatId) {
  const chatMode = config.telegram?.chatMeta?.[String(chatId)]?.busyMessageMode;
  const mode = chatMode || config.telegram?.busyMessageMode;
  return mode === "steer" ? "steer" : "queue";
}

export async function routeBusyPrompt({
  chatState,
  prompt,
  mode = "queue",
  replaceQueued = false,
  ctx = null,
  receipt = null,
  coalesceQueued = false
}: {
  chatState: ChatState;
  prompt: string;
  mode?: string;
  replaceQueued?: boolean;
  ctx?: PromptContext | null;
  receipt?: PromptReceipt | null;
  coalesceQueued?: boolean;
}) {
  if (coalesceQueued && !replaceQueued && !receipt && coalesceLastQueuedPrompt(chatState, prompt, ctx)) {
    return { disposition: "coalesced" };
  }

  const session = chatState.activeSession;
  if (
    mode === "steer"
    && !replaceQueued
    && !chatState.continueAfterClose
    && !chatState.beforeNextPrompt
    && session?.isStreaming
    && typeof session.steer === "function"
    && !receipt
  ) {
    try {
      await session.steer(prompt);
      return { disposition: "steered" };
    } catch (error) {
      queueChatPrompt(chatState, prompt, { ctx, receipt, coalescible: coalesceQueued });
      return { disposition: "queued", steerError: error };
    }
  }

  queueChatPrompt(chatState, prompt, {
    replace: replaceQueued,
    ctx,
    receipt,
    coalescible: coalesceQueued
  });
  return { disposition: "queued" };
}

export function stopQueuedTelegramTyping(chatState: ChatState) {
  chatState.stopQueuedTyping?.();
  chatState.stopQueuedTyping = null;
}

export async function drainChatPromptQueue({
  chatState,
  initialPrompt,
  initialCtx = null,
  initialReceipt = null,
  processPrompt,
  onPromptFailure,
  onPromptInterrupted,
  beforeInitialPrompt
}: {
  chatState: ChatState;
  initialPrompt: string;
  initialCtx?: PromptContext | null;
  initialReceipt?: PromptReceipt | null;
  processPrompt: (item: ReturnType<typeof takeQueuedPrompt>) => Promise<unknown>;
  onPromptFailure?: (error: unknown) => Promise<void>;
  onPromptInterrupted?: (error: unknown) => void;
  beforeInitialPrompt?: () => Promise<void>;
}) {
  let currentPrompt = initialPrompt;
  let currentCtx = initialCtx;
  let currentReceipt = initialReceipt;
  let firstFailure = null;

  try {
    await beforeInitialPrompt?.();
    while (currentPrompt) {
      while (chatState.beforeNextPrompt) {
        const gate = chatState.beforeNextPrompt;
        await gate;
        if (chatState.beforeNextPrompt === gate) chatState.beforeNextPrompt = null;
      }
      if (chatState.continueAfterClose && chatState.pendingPrompts.length) {
        const queued = takeQueuedPrompt(chatState);
        currentPrompt = queued.prompt;
        currentCtx = queued.ctx;
        currentReceipt = queued.receipt;
        chatState.continueAfterClose = false;
      }
      try {
        if (!currentReceipt?.deferStart) currentReceipt?.start?.();
        await processPrompt({ prompt: currentPrompt, ctx: currentCtx, receipt: currentReceipt });
        currentReceipt?.resolve({ status: "completed" });
      } catch (error) {
        currentReceipt?.reject(error);
        if (chatState.continueAfterClose && chatState.pendingPrompts.length) {
          await onPromptInterrupted?.(error);
        } else {
          firstFailure ??= error;
          await onPromptFailure?.(error);
        }
      } finally {
        currentCtx = null;
        currentReceipt = null;
      }

      const queued = takeQueuedPrompt(chatState);
      currentPrompt = queued.prompt;
      currentCtx = queued.ctx;
      currentReceipt = queued.receipt;
      chatState.continueAfterClose = false;
    }
    if (firstFailure) throw firstFailure;
  } finally {
    stopQueuedTelegramTyping(chatState);
    chatState.processing = false;
    chatState.activeSession = null;
  }
}
