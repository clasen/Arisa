import type { ArtifactStore } from "../core/artifacts/artifact-store.js";
import type { TaskStore } from "../core/tasks/task-store.js";
import type { ToolRegistry } from "../core/tools/tool-registry.js";
import type { AgentManager } from "../core/agent/agent-manager.js";
import type { ToolResourceNoteStore } from "../core/tools/tool-resource-note-store.js";
import type { ChatId, Logger } from "../core/types.js";
import { createCapabilityService } from "../core/capabilities/capability-service.js";

const ipcMethods = new Set([
  "tools.list",
  "tools.help",
  "tools.skills",
  "tools.setConfig",
  "tools.setResourceNote",
  "tools.getResourceNote",
  "tools.run",
  "tools.installOfficial",
  "artifacts.createText",
  "artifacts.listRecent",
  "artifacts.get",
  "artifacts.deliver",
  "tasks.add",
  "tasks.list",
  "tasks.cancel",
  "tasks.cancelAll",
  "agent.enqueueEvent",
  "paths.getChatToolStateDir",
  "paths.getToolStateDir",
  "paths.getChatToolTmpDir",
  "paths.getToolTmpDir",
  "paths.getChatArtifactsDir"
]);

export function createArisaCapabilities({
  capabilityService,
  artifactStore,
  taskStore,
  toolRegistry,
  agentManager,
  resourceNotes,
  installOfficialTool,
  logger
}: {
  agentManager?: Pick<AgentManager, "runTool">;
  resourceNotes?: ToolResourceNoteStore;
  installOfficialTool?: (...args: any[]) => any;
  logger?: Logger;
} & (
  | { capabilityService: ReturnType<typeof createCapabilityService>; artifactStore?: never; taskStore?: never; toolRegistry?: never }
  | { capabilityService?: undefined; artifactStore: ArtifactStore; taskStore: TaskStore; toolRegistry: ToolRegistry }
)) {
  const service = capabilityService || createCapabilityService({
    artifactStore,
    taskStore,
    toolRegistry,
    toolExecutor: agentManager,
    resourceNotes,
    installOfficialTool,
    logger
  });

  return {
    dispatch: ({ method, toolName, chatId = null, params = {} }: { method?: string; toolName?: string; chatId?: ChatId | null; params?: Record<string, any> } = {}) => service.execute({
      method,
      actorToolName: toolName,
      chatId,
      params,
      context: {
        allowedMethods: ipcMethods,
        unknownMethodLabel: "IPC"
      }
    })
  };
}
