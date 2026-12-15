import type { ArtifactStore } from "../core/artifacts/artifact-store.js";
import type { TaskStore } from "../core/tasks/task-store.js";
import type { ToolRegistry } from "../core/tools/tool-registry.js";
import type { ChatId } from "../core/types.js";
import { materializeToolOutput } from "../core/tools/tool-output-materializer.js";

export function createHeadlessToolExecutor({ artifactStore, taskStore, toolRegistry }: { artifactStore?: ArtifactStore; taskStore?: TaskStore; toolRegistry?: ToolRegistry } = {}) {
  if (!artifactStore || !taskStore || !toolRegistry) {
    throw new Error("Headless tool executor requires artifact, task, and tool stores");
  }

  return {
    async runTool({ name, request, chatId }: { name: string; request: Record<string, any>; chatId: ChatId }) {
      await toolRegistry.load();
      const result = await toolRegistry.run({ name, request, chatId });
      return materializeToolOutput({ result, name, chatId, artifactStore, taskStore });
    }
  };
}
