import type { ArisaConfig } from "../../core/config/config-defaults.js";
import type { ChatId, RoutingContext, TelegramRoute } from "../../core/types.js";
import type { Api } from "grammy";

const anonymousGroupBotId = 1087968824;

function asInteger(value: unknown) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function workspaceGroupConfig(config: ArisaConfig, chatId: ChatId) {
  const entry = config.telegram?.ownerWorkspaceGroups?.[String(chatId)];
  if (!entry || typeof entry !== "object") return null;
  const ownerChatId = asInteger(entry.ownerChatId);
  const generalTopicId = asInteger(entry.generalTopicId) ?? 1;
  if (ownerChatId == null || generalTopicId < 1) return null;
  return { ownerChatId, generalTopicId };
}

export function telegramMessageThreadId(ctx: RoutingContext) {
  return asInteger(ctx?.message?.message_thread_id ?? ctx?.msg?.message_thread_id) ?? 1;
}

export function topicSessionId({ ownerChatId, groupChatId, threadId, generalTopicId = 1 }: { ownerChatId: ChatId; groupChatId: number; threadId: number; generalTopicId?: number | null }) {
  if (threadId === generalTopicId) return String(ownerChatId);
  return `${ownerChatId}--telegram-group-${Math.abs(groupChatId)}--topic-${threadId}`;
}

export function privateTopicSessionId({ chatId, threadId }: { chatId: ChatId; threadId: number }) {
  return `${chatId}--telegram-private-topic-${threadId}`;
}

export function workspaceTopicSessionId(route: TelegramRoute, threadId: number) {
  if (route.privateTopics) return privateTopicSessionId({ chatId: route.ownerChatId!, threadId });
  return topicSessionId({
    ownerChatId: route.ownerChatId!,
    groupChatId: route.transportChatId as number,
    threadId,
    generalTopicId: route.generalTopicId
  });
}

function resolvePrivateChatRoute({ ctx, chatId, privateTopicsEnabled }: { ctx: RoutingContext; chatId: ChatId; privateTopicsEnabled: boolean }) {
  const threadId = asInteger(ctx?.message?.message_thread_id ?? ctx?.msg?.message_thread_id);
  if (ctx?.chat?.type !== "private" || (threadId == null && !privateTopicsEnabled)) {
    return {
      ok: true as const,
      workspace: false as const,
      sessionId: String(chatId),
      scopeChatId: chatId,
      transportChatId: chatId,
      threadId: null
    };
  }
  return {
    ok: true as const,
    workspace: true as const,
    privateTopics: true,
    ownerChatId: chatId,
    sessionId: threadId == null ? String(chatId) : privateTopicSessionId({ chatId, threadId }),
    scopeChatId: chatId,
    transportChatId: chatId,
    threadId,
    topicThreadId: threadId,
    generalTopicId: null
  };
}

export async function verifyOwnerWorkspaceGroup({ api, groupChatId, ownerChatId, senderId }: { api: Api; groupChatId: number; ownerChatId: ChatId; senderId?: ChatId }) {
  const [memberCount, administrators, me] = await Promise.all([
    api.getChatMemberCount(groupChatId),
    api.getChatAdministrators(groupChatId),
    api.getMe()
  ]);
  const creator = administrators.find((member) => member.status === "creator");
  const bot = administrators.find((member) => member.user?.id === me.id);
  const senderAllowed = senderId === ownerChatId || senderId === me.id || senderId === anonymousGroupBotId;
  if (memberCount !== 2) return { ok: false as const, reason: "member-count", memberCount };
  if (creator?.user?.id !== ownerChatId) return { ok: false as const, reason: "owner-mismatch", memberCount };
  if (!bot) return { ok: false as const, reason: "bot-not-admin", memberCount };
  if (!senderAllowed) return { ok: false as const, reason: "sender-mismatch", memberCount };
  return { ok: true as const, memberCount };
}

export async function resolveTelegramWorkspaceRoute({ config, api, ctx, privateTopicsEnabled = false }: { config: ArisaConfig; api: Api; ctx: RoutingContext; privateTopicsEnabled?: boolean }) {
  const groupChatId = asInteger(ctx?.chat?.id)!;
  const configured = workspaceGroupConfig(config, groupChatId);
  if (!configured) return resolvePrivateChatRoute({ ctx, chatId: groupChatId, privateTopicsEnabled });
  if (ctx.chat?.type !== "supergroup" || !ctx.chat?.is_forum) {
    return { ok: false as const, workspace: true as const, reason: "forum-required" };
  }
  const gate = await verifyOwnerWorkspaceGroup({
    api,
    groupChatId,
    ownerChatId: configured.ownerChatId,
    senderId: ctx?.from?.id
  });
  if (!gate.ok) return { ...gate, workspace: true as const };
  const topicThreadId = telegramMessageThreadId(ctx);
  const generalTopic = topicThreadId === configured.generalTopicId;
  return {
    ok: true as const,
    workspace: true as const,
    ownerChatId: configured.ownerChatId,
    sessionId: topicSessionId({
      ownerChatId: configured.ownerChatId,
      groupChatId,
      threadId: topicThreadId,
      generalTopicId: configured.generalTopicId
    }),
    scopeChatId: configured.ownerChatId,
    transportChatId: groupChatId,
    threadId: generalTopic ? null : topicThreadId,
    topicThreadId,
    generalTopicId: configured.generalTopicId
  };
}
