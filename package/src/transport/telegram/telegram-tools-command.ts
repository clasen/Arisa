import type { Logger, PromptContext, TelegramRoute } from "../../core/types.js";
import type { ToolRegistry } from "../../core/tools/tool-registry.js";
import type { Context } from "grammy";
import { getErrorMessage } from "../../core/agent/auth-flow.js";
import { formatToolUsageReport } from "../../runtime/tool-usage-report.js";
import { renderTelegramHtml } from "./text-format.js";

export function createTelegramToolsCommandHandler({
  authorize,
  contextRoute,
  toolRegistry,
  withTyping,
  logger
}: {
  authorize: (ctx: Context) => Promise<{ ok: boolean }>;
  contextRoute: (ctx: PromptContext) => TelegramRoute;
  toolRegistry: ToolRegistry;
  withTyping: <T>(ctx: Context, work: () => Promise<T>) => Promise<T>;
  logger?: Logger;
}) {
  return async (ctx: Context) => {
    logger?.log("telegram", `/tools command received in chat ${ctx.chat!.id}`);
    return withTyping(ctx, async () => {
      const auth = await authorize(ctx);
      if (!auth.ok) return;
      try {
        const report = await toolRegistry.usage(contextRoute(ctx).scopeChatId);
        await ctx.reply(renderTelegramHtml(formatToolUsageReport(report)), { parse_mode: "HTML" });
        logger?.log("telegram", `/tools command completed in chat ${ctx.chat!.id}`);
      } catch (error) {
        const message = getErrorMessage(error);
        logger?.error("telegram", `/tools command failed in chat ${ctx.chat!.id}: ${message}`);
        await ctx.reply(`Tool usage report failed: ${message}`);
      }
    });
  };
}
