export type ToolResult = {
  ok: boolean;
  status?: string;
  error?: unknown;
  missingConfig?: string[];
  resolution?: Record<string, unknown>;
  output?: Record<string, any>;
  [key: string]: unknown;
};

export function toolOk(output: Record<string, any> = {}, extra: Record<string, unknown> = {}) {
  return { ok: true as const, output, ...extra };
}

export function toolError(error: unknown, extra: Record<string, any> = {}) {
  return {
    ok: false as const,
    status: extra.status || "failed",
    error,
    ...extra
  };
}

export function toolNeedsConfig({ tool, missingConfig = [], configPath, message }: { tool?: string; missingConfig?: string[]; configPath?: string; message?: string } = {}) {
  return {
    ok: false as const,
    status: "needs_config",
    error: message || `Missing tool configuration${tool ? ` for ${tool}` : ""}.`,
    missingConfig,
    configPath,
    resolution: {
      type: "user_config_required",
      tool,
      missingConfig,
      configPath
    }
  };
}

export function normalizeToolResult(name: string, result: Record<string, any> = {}): ToolResult {
  if (!result || typeof result !== "object") {
    return toolError(`Invalid tool response for ${name}`);
  }

  if (result.ok === false && result.missingConfig?.length) {
    return {
      ...toolNeedsConfig({
        tool: name,
        missingConfig: result.missingConfig,
        configPath: result.configPath,
        message: result.error
      }),
      ...result,
      status: result.status || "needs_config",
      resolution: result.resolution || {
        type: "user_config_required",
        tool: name,
        missingConfig: result.missingConfig,
        configPath: result.configPath
      }
    };
  }

  if (result.ok === false) {
    return {
      ...toolError(result.error || `Tool failed: ${name}`),
      ...result,
      status: result.status || "failed"
    };
  }

  if (result.ok === true) {
    return {
      ...toolOk(result.output || {}),
      ...result,
      status: result.status || "ok"
    };
  }

  return toolError(`Invalid tool response for ${name}`, { rawResult: result });
}
