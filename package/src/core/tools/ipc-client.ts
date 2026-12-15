import type { ChatId } from "../types.js";
import crypto from "node:crypto";
import net from "node:net";
import { arisaIpcSocketFile } from "../../platform/paths.js";

const DEFAULT_TIMEOUT_MS = 10_000;

function requestIpc({ socketPath, request, timeoutMs = DEFAULT_TIMEOUT_MS }: { socketPath: string; request: Record<string, unknown>; timeoutMs?: number }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = "";
    let settled = false;

    function finish(fn: (value: unknown) => void, value: unknown) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.end();
      fn(value);
    }

    const timeout = setTimeout(() => {
      socket.destroy();
      finish(reject, new Error("Arisa IPC request timed out"));
    }, timeoutMs);
    timeout.unref?.();

    socket.setEncoding("utf8");
    socket.once("connect", () => {
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) return;
      const line = buffer.slice(0, newlineIndex);
      try {
        const response = JSON.parse(line);
        if (!response.ok) {
          finish(reject, new Error(response.error || "Arisa IPC request failed"));
          return;
        }
        finish(resolve, response.result);
      } catch (error) {
        finish(reject, error);
      }
    });
    socket.once("error", (error) => {
      finish(reject, error);
    });
    socket.once("close", () => {
      finish(reject, new Error("Arisa IPC connection closed before response"));
    });
  });
}

export function createArisaClient({
  toolName,
  chatId = null,
  socketPath = process.env.ARISA_IPC_SOCKET || arisaIpcSocketFile
}: { toolName?: string; chatId?: ChatId | null; socketPath?: string } = {}) {
  if (typeof toolName !== "string" || !toolName.trim()) {
    throw new Error("toolName is required");
  }

  const call = (method: string, params: Record<string, unknown> = {}, options: { timeoutMs?: number } = {}) => requestIpc({
    socketPath,
    timeoutMs: options.timeoutMs,
    request: {
      id: crypto.randomUUID(),
      method,
      toolName,
      chatId,
      params
    }
  });

  return {
    artifacts: {
      createText: (params: Record<string, unknown>) => call("artifacts.createText", params),
      listRecent: (params: Record<string, unknown>) => call("artifacts.listRecent", params),
      get: (params: Record<string, unknown>) => call("artifacts.get", params),
      deliver: (params: Record<string, unknown>) => call("artifacts.deliver", params, { timeoutMs: 120_000 })
    },
    tasks: {
      add: (params: Record<string, unknown>) => call("tasks.add", params),
      list: (params: Record<string, unknown>) => call("tasks.list", params),
      cancel: (params: Record<string, unknown>) => call("tasks.cancel", params),
      cancelAll: () => call("tasks.cancelAll")
    },
    agent: {
      enqueueEvent: (params: Record<string, unknown>) => call("agent.enqueueEvent", params)
    },
    tools: {
      list: (params: Record<string, unknown> = {}) => call("tools.list", params),
      help: (params: Record<string, unknown>) => call("tools.help", params),
      skills: (params: Record<string, unknown>) => call("tools.skills", params),
      setConfig: (params: Record<string, unknown>) => call("tools.setConfig", params),
      setResourceNote: (params: Record<string, unknown>) => call("tools.setResourceNote", params),
      getResourceNote: (params: Record<string, unknown>) => call("tools.getResourceNote", params),
      installOfficial: (params: Record<string, unknown>, options?: { timeoutMs?: number }) => call("tools.installOfficial", params, options),
      run: (params: Record<string, unknown>, options?: { timeoutMs?: number }) => call("tools.run", params, options)
    },
    paths: {
      getChatToolStateDir: () => call("paths.getChatToolStateDir"),
      getToolStateDir: () => call("paths.getToolStateDir"),
      getChatToolTmpDir: () => call("paths.getChatToolTmpDir"),
      getToolTmpDir: () => call("paths.getToolTmpDir"),
      getChatArtifactsDir: () => call("paths.getChatArtifactsDir")
    }
  };
}
