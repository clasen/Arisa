import type { Artifact, ChatId } from "../types.js";
import type { ToolRegistry } from "../tools/tool-registry.js";
import type { ArtifactStore } from "./artifact-store.js";

function mimeMatches(pattern: string, mimeType = "") {
  const normalizedMimeType = mimeType.split(";")[0].trim().toLowerCase();
  const normalizedPattern = pattern?.trim().toLowerCase();
  if (!normalizedPattern || !normalizedMimeType) return false;
  if (normalizedPattern === normalizedMimeType) return true;
  if (normalizedPattern.endsWith("/*")) return normalizedMimeType.startsWith(`${normalizedPattern.slice(0, -2)}/`);
  return false;
}

function toolSupportsArtifact(tool: Record<string, any>, artifact: Artifact) {
  const inputs = Array.isArray(tool.input) ? tool.input : [];
  return inputs.some((input) => mimeMatches(input, artifact.mimeType));
}

function toolProduces(tool: Record<string, any>, mimeType: string) {
  const outputs = Array.isArray(tool.output) ? tool.output : [];
  return outputs.some((output) => mimeMatches(output, mimeType));
}

function looksLikeAudioTranscriptionTool(tool: Record<string, any>) {
  return /transcri|whisper|speech.?to.?text|audio.?to.?text/i.test(`${tool.name} ${tool.description || ""}`);
}

export function shouldNormalizeArtifactToText(artifact: Artifact | null, desiredMimeType = "text/plain") {
  const mimeType = artifact?.mimeType?.split(";")[0].trim().toLowerCase();
  return desiredMimeType === "text/plain"
    && (mimeType?.startsWith("audio/") || mimeType?.startsWith("video/"));
}

export function selectPipeTool({ toolRegistry, artifact, desiredMimeType }: { toolRegistry: ToolRegistry; artifact: Artifact; desiredMimeType: string }) {
  const tools = toolRegistry.list()
    .filter((tool) => toolSupportsArtifact(tool, artifact))
    .filter((tool) => toolProduces(tool, desiredMimeType));

  if (shouldNormalizeArtifactToText(artifact, desiredMimeType)) {
    return tools.find(looksLikeAudioTranscriptionTool) || null;
  }

  return null;
}

export async function normalizeArtifactForReasoning({
  artifact,
  desiredMimeType = "text/plain",
  toolRegistry,
  chatArtifactStore,
  chatId
}: {
  artifact: Artifact;
  desiredMimeType?: string;
  toolRegistry: ToolRegistry;
  chatArtifactStore: ReturnType<ArtifactStore["forChat"]>;
  chatId: ChatId;
}) {
  if (!artifact) return { normalizedArtifact: null, toolResult: null, toolName: "" };

  if (!shouldNormalizeArtifactToText(artifact, desiredMimeType)) {
    return { normalizedArtifact: null, toolResult: null, toolName: "" };
  }

  const tool = selectPipeTool({ toolRegistry, artifact, desiredMimeType });
  if (!tool) {
    return {
      normalizedArtifact: null,
      toolResult: {
        ok: false,
        status: "failed",
        error: `No registered tool can normalize ${artifact.mimeType} to ${desiredMimeType}.`
      },
      toolName: ""
    };
  }

  const result = await toolRegistry.run({
    name: tool.name,
    request: { artifact, args: {} },
    chatId
  });

  if (!result.ok) {
    return { normalizedArtifact: null, toolResult: result, toolName: tool.name };
  }

  if (!result.output?.text) {
    return {
      normalizedArtifact: null,
      toolResult: { ok: false, status: "failed", error: "Normalization returned no text." },
      toolName: tool.name
    };
  }

  const normalizedArtifact = await chatArtifactStore.createText({
    text: result.output.text,
    mimeType: desiredMimeType,
    source: { type: "tool", toolName: tool.name },
    metadata: { fromArtifactId: artifact.id, tool: tool.name, normalization: true }
  });

  return { normalizedArtifact, toolResult: result, toolName: tool.name };
}
