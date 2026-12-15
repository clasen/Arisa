import type { ArisaConfig } from "../../core/config/config-defaults.js";
import type { ChatId } from "../../core/types.js";

export async function authorizeChat({ config, chatId, saveConfig, chatMeta = null }: {
  config: ArisaConfig;
  chatId: ChatId;
  saveConfig: (config: ArisaConfig) => Promise<void>;
  chatMeta?: Record<string, any> | null;
}) {
  config.telegram.chatMeta ||= {};

  if (chatMeta) {
    config.telegram.chatMeta[chatId] = {
      ...(config.telegram.chatMeta[chatId] || {}),
      ...chatMeta
    };
  }

  if (config.telegram.authorizedChatIds.includes(chatId)) {
    if (chatMeta) await saveConfig(config);
    return { ok: true, firstTime: false };
  }

  if (config.telegram.authorizedChatIds.length >= config.telegram.maxChatIds) {
    return { ok: false, reason: "max-chat-ids" };
  }

  config.telegram.authorizedChatIds.push(chatId);
  await saveConfig(config);
  return { ok: true, firstTime: true };
}
