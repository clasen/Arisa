import type { Artifact, ChatId, Logger, SessionBridge } from "../types.js";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { getCoreCodingTools } from "./core-tools.js";
import { maxScheduledTaskListLimit } from "../capabilities/capability-service.js";

// Tool results are retained in memory and persisted in the Pi session for every turn.
// Keep a single compact copy: Arisa never reads `details` back, so duplicating the
// result there (plus indentation) only inflates session memory and compaction pressure.
function jsonResult(result: Record<string, any>, text = JSON.stringify(result)) {
  return { details: undefined, content: [{ type: "text" as const, text }] };
}

function nativeTools(policy: ReturnType<typeof import("./core-tools.js").buildPiToolPolicy>) {
  return [{
    name: "system_shell",
    source: "arisa-native",
    description: "Run native system shell commands in the active Arisa workspace.",
    workspaceDir: policy.workspaceDir,
    shell: policy.shell.shellPath || (process.platform === "win32" ? "powershell" : "sh"),
    enabled: !(policy.excludeTools || []).includes("system_shell")
  }];
}

export function createPiCapabilityTools({ capabilityService, telegram, chatId, policy, logger, toolFanout }: {
  capabilityService: Record<string, any>;
  telegram: SessionBridge;
  chatId: ChatId;
  policy: ReturnType<typeof import("./core-tools.js").buildPiToolPolicy>;
  logger?: Logger;
  toolFanout: import("./worker-tool-fanout.js").WorkerToolFanoutController;
}) {
  if (!capabilityService?.execute) throw new Error("Pi capability tools require CapabilityService");

  const baseContext = {
    telegram,
    returnMissingArtifact: true,
    selectScheduledTasks: true,
    wrapTaskResult: true,
    allowTargetToolName: true,
    delivery: async (artifact: Artifact, options: Record<string, any>) => {
      logger?.log("agent", `deliver artifact ${artifact.id} as ${options.method}`);
      await telegram.sendMedia(artifact.path!, options);
      return {
        method: options.method,
        fileName: options.filename,
        artifactId: artifact.id
      };
    }
  };

  const runWithFanout = <T>(work: () => Promise<T>) => toolFanout?.run ? toolFanout.run(work) : work();
  const execute = (actorToolName: string, method: string, params: Record<string, any> = {}, context: Record<string, any> = {}) => capabilityService.execute({
    method,
    actorToolName,
    chatId,
    params,
    context: {
      ...baseContext,
      taskContext: telegram.getTaskContext(),
      agentTaskExecution: telegram.getAgentTaskExecution?.() || null,
      ...context
    }
  });

  return [
    defineTool({
      name: "list_tools",
      label: "List tools",
      description: "List Arisa tools, or search installed tool metadata by capability with automatic official-catalog fallback.",
      parameters: Type.Object({ query: Type.Optional(Type.String()) }),
      execute: async (_id, params) => jsonResult(await execute("list_tools", "tools.list", params, {
        workspaceDir: policy.workspaceDir,
        coreTools: getCoreCodingTools({ tools: policy.tools, excludeTools: policy.excludeTools }),
        nativeTools: nativeTools(policy)
      }))
    }),
    defineTool({
      name: "tool_help",
      label: "Tool help",
      description: "Show --help text for a CLI tool.",
      parameters: Type.Object({ name: Type.String() }),
      execute: async (_id, params) => {
        const help = await execute("tool_help", "tools.help", params);
        return { details: undefined, content: [{ type: "text" as const, text: help }] };
      }
    }),
    defineTool({
      name: "tool_skills",
      label: "Tool skills",
      description: "Show skills assigned to a CLI tool via its manifest skillHints.",
      parameters: Type.Object({ name: Type.String() }),
      execute: async (_id, params) => {
        const skills: { content?: string; [key: string]: unknown }[] = await execute("tool_skills", "tools.skills", params);
        const visible = skills.map(({ content, ...item }) => item);
        return jsonResult(visible);
      }
    }),
    defineTool({
      name: "set_tool_config",
      label: "Set tool config",
      description: "Write a tool config value scoped to the current chat.",
      parameters: Type.Object({ name: Type.String(), field: Type.String(), value: Type.String() }),
      execute: async (_id, params) => jsonResult(await execute("set_tool_config", "tools.setConfig", params))
    }),
    defineTool({
      name: "set_tool_resource_note",
      label: "Set tool resource note",
      description: "Set or clear a deterministic chat-scoped note of up to 200 characters for one tool resource.",
      parameters: Type.Object({
        name: Type.String(),
        resourceId: Type.String(),
        note: Type.String()
      }),
      execute: async (_id, params) => jsonResult(await execute("set_tool_resource_note", "tools.setResourceNote", params))
    }),
    defineTool({
      name: "run_tool",
      label: "Run tool",
      description: "Run a CLI tool using text input or an artifactId. Inspect the returned status/resolution fields. If a tool reports missing config, ask the user naturally, use set_tool_config, and retry. Set `deliver: true` to also send the generated file to the chat in one step (only when you want the user to receive it now, not for intermediate pipe steps).",
      parameters: Type.Object({
        name: Type.String(),
        artifactId: Type.Optional(Type.String()),
        text: Type.Optional(Type.String()),
        resourceId: Type.Optional(Type.String()),
        args: Type.Optional(Type.Record(Type.String(), Type.String())),
        deliver: Type.Optional(Type.Boolean())
      }),
      execute: async (_id, params) => jsonResult(await runWithFanout(
        () => execute("run_tool", "tools.run", params)
      ))
    }),
    defineTool({
      name: "list_scheduled_tasks",
      label: "List scheduled tasks",
      description: "List scheduled async tasks for the current Telegram chat. Without a status it returns only active tasks (pending, running, authentication-blocked). Pass status (done, failed, outcome_uncertain) to read history. Results default to 50 tasks and accept an optional limit up to 100.",
      parameters: Type.Object({
        status: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: maxScheduledTaskListLimit }))
      }),
      execute: async (_id, params) => jsonResult(await execute("list_scheduled_tasks", "tasks.list", params))
    }),
    defineTool({
      name: "cancel_scheduled_task",
      label: "Cancel scheduled task",
      description: "Cancel one scheduled async task by id for the current Telegram chat.",
      parameters: Type.Object({ id: Type.String() }),
      execute: async (_id, params) => jsonResult(await execute("cancel_scheduled_task", "tasks.cancel", params))
    }),
    defineTool({
      name: "cancel_all_scheduled_tasks",
      label: "Cancel all scheduled tasks",
      description: "Cancel all active async tasks, including authentication-blocked tasks, for the current Telegram chat.",
      parameters: Type.Object({}),
      execute: async () => jsonResult(await execute("cancel_all_scheduled_tasks", "tasks.cancelAll"))
    }),
    defineTool({
      name: "create_telegram_topic",
      label: "Create Telegram topic",
      description: "Create and initialize a new topic in the current Telegram chat with topics (private chat or owner-only forum). Topic names are dynamic, and context seeds the isolated session without copying unrelated history.",
      parameters: Type.Object({
        name: Type.String({ minLength: 1, maxLength: 128 }),
        context: Type.String({ minLength: 1, maxLength: 4000 }),
        emoji: Type.Optional(Type.String({ minLength: 1, maxLength: 16, description: "Topic icon as a plain emoji from Telegram's topic icon set." }))
      }),
      execute: async (_id, params) => jsonResult(await execute("create_telegram_topic", "telegram.createTopic", params))
    }),
    defineTool({
      name: "initialize_telegram_topic",
      label: "Initialize Telegram topic",
      description: "Seed or replace the isolated context of an existing topic in the current Telegram chat with topics.",
      parameters: Type.Object({
        messageThreadId: Type.Integer({ minimum: 2 }),
        name: Type.String({ minLength: 1, maxLength: 128 }),
        context: Type.String({ minLength: 1, maxLength: 4000 })
      }),
      execute: async (_id, params) => jsonResult(await execute("initialize_telegram_topic", "telegram.initializeTopic", params))
    }),
    defineTool({
      name: "rename_telegram_topic",
      label: "Rename Telegram topic",
      description: "Rename a topic in the current Telegram chat with topics. Omit messageThreadId to rename the topic this conversation is in.",
      parameters: Type.Object({
        messageThreadId: Type.Optional(Type.Integer({ minimum: 2 })),
        name: Type.String({ minLength: 1, maxLength: 128 })
      }),
      execute: async (_id, params) => jsonResult(await execute("rename_telegram_topic", "telegram.renameTopic", params))
    }),
    defineTool({
      name: "set_telegram_topic_icon",
      label: "Set Telegram topic icon",
      description: "Set or remove the icon of a topic in the current Telegram chat with topics. Pass a plain emoji from Telegram's topic icon set, or an empty string to remove the icon. Omit messageThreadId to target the topic this conversation is in. An unsupported emoji returns the list of available icons.",
      parameters: Type.Object({
        messageThreadId: Type.Optional(Type.Integer({ minimum: 2 })),
        emoji: Type.String({ maxLength: 16 })
      }),
      execute: async (_id, params) => jsonResult(await execute("set_telegram_topic_icon", "telegram.setTopicIcon", params))
    }),
    defineTool({
      name: "delete_telegram_topic",
      label: "Delete Telegram topic",
      description: "Permanently delete a topic, all its messages, and its isolated session from the current Telegram chat with topics. Irreversible: call it only after the user explicitly confirmed deleting that exact topic. The topic this conversation is in cannot be deleted from inside it.",
      parameters: Type.Object({
        messageThreadId: Type.Integer({ minimum: 2 })
      }),
      execute: async (_id, params) => jsonResult(await execute("delete_telegram_topic", "telegram.deleteTopic", params))
    }),
    defineTool({
      name: "send_artifact",
      label: "Send artifact",
      description: "Deliver an existing chat artifact to the current Telegram chat. Pass the `artifactId` returned by run_tool or from an inbound file. The delivery method and filename are derived from the artifact (its delivery hint, kind, and stored name); internal local paths are never exposed. No caption is shown by default, since the filename already appears on the attachment; set `caption` only to add a separate visible label, or `method` to override the delivery method. The artifact is not deleted.",
      parameters: Type.Object({
        artifactId: Type.String(),
        caption: Type.Optional(Type.String()),
        method: Type.Optional(Type.Union([
          Type.Literal("voice"),
          Type.Literal("audio"),
          Type.Literal("document")
        ]))
      }),
      execute: async (_id, params) => {
        const result = await execute("send_artifact", "artifacts.deliver", params);
        if (result?.ok === false) return jsonResult(result);
        return jsonResult({ ok: true, sent: result }, `Media sent to Telegram as ${result.method}.`);
      }
    })
  ];
}
