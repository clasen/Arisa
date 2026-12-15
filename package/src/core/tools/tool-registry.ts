import type { ArisaError, ChatId, Logger } from "../types.js";
import { mkdir, readdir, readFile, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { getOfficialToolBaselinesDir, getToolConfigPath, getToolTmpDir, getChatToolTmpDir, toolsDir as userToolsRoot } from "../../platform/paths.js";
import { loadToolConfig, parseConfigModule, writeToolConfig } from "./tool-config.js";
import { normalizeToolResult } from "./tool-result.js";
import { readDaemonDiagnostic } from "./daemon-processes.js";
import { createDaemonRuntime } from "./daemon-runtime.js";
import { daemonConfigDefaults } from "../config/config-defaults.js";
import { SkillRegistry } from "../skills/skill-registry.js";
import { ToolUsageStore } from "./tool-usage-store.js";
import { inspectToolDependencies, normalizeToolDependencies } from "./tool-dependencies.js";
import { normalizeToolExecution, normalizeToolExecutionPolicy, WeightedResourceGovernor } from "./weighted-resource-governor.js";
import {
  isolatedToolProcessInvocation,
  runToolHelpProcess,
  runToolProcess,
  toolProcessEnv
} from "./tool-process-runner.js";

export { createToolOutputParser } from "./tool-process-output.js";
export { isolatedToolProcessInvocation } from "./tool-process-runner.js";

const defaultToolHelpTimeoutMs = 10_000;
const defaultToolRunTimeoutMs = 30 * 60_000;
const defaultToolKillGraceMs = 2_000;

interface ToolManifest {
  name: string;
  version?: string;
  packageDigest?: string;
  description: string;
  requirements?: unknown;
  toolDependencies?: Record<string, string>;
  input: unknown;
  output: unknown;
  configSchema?: Record<string, unknown>;
  category?: string;
  keywords?: string[];
  skillHints?: { name: string; when: string }[];
  daemon?: { scope: string; health?: string; protocol?: string; autoStart?: boolean };
  execution?: Record<string, unknown>;
  entry?: string;
}

type RegisteredTool = Awaited<ReturnType<ToolRegistry["readToolEntry"]>>;
type EntryCache = Map<string, { fingerprint: string; tool: RegisteredTool }>;

function positiveDuration(value: number, fallback: number) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function canonicalRequestValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalRequestValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalRequestValue((value as Record<string, unknown>)[key])]));
  }
  return value === undefined ? null : value;
}

function concurrentExecutionKey(name: string, chatId: ChatId | null | undefined, request: Record<string, any>) {
  const serialized = JSON.stringify(canonicalRequestValue({ name, chatId: chatId == null ? null : String(chatId), request }));
  return createHash("sha256").update(serialized).digest("hex");
}

export function readyDaemonAdmission(tool: Record<string, any>, diagnostic: Record<string, any> | null) {
  const reusable = Boolean(tool?.daemon)
    && diagnostic?.alive === true
    && diagnostic?.state === "ready"
    && diagnostic?.restart?.requested !== true;
  return reusable ? { ignoreWorkerRss: true } : {};
}

function declaredDaemonScope(tool: Record<string, any>, chatId: ChatId | null) {
  if (!tool?.daemon) return null;
  return tool.daemon.scope === "chat"
    ? { type: "chat", chatId: chatId! }
    : { type: "global" };
}

function nativeDaemonScope(tool: Record<string, any>, chatId: ChatId | null) {
  return tool?.daemon?.protocol === "arisa-daemon-v1" ? declaredDaemonScope(tool, chatId) : null;
}

function executionForLease(execution: ReturnType<typeof normalizeToolExecution>, lease: import("./weighted-resource-governor.js").ResourceLease) {
  if (!execution) return null;
  return {
    ...execution,
    maxHeapMb: lease.heapLimitMb || execution.maxHeapMb,
    maxMemoryMb: lease.memoryLimitMb || execution.maxMemoryMb,
    memoryHighPercent: lease.memoryHighPercent,
    swapMaxMb: lease.swapMaxMb
  };
}

function requirementNames(requirements: unknown) {
  if (Array.isArray(requirements)) {
    return requirements.map((item) => typeof item === "string" ? item : item?.name).filter(Boolean);
  }
  if (requirements && typeof requirements === "object") return Object.keys(requirements);
  return [];
}

function normalizeCategory(category: unknown) {
  if (typeof category !== "string") return null;
  const trimmed = category.trim();
  return trimmed || null;
}

function normalizeKeywords(keywords: unknown) {
  if (!Array.isArray(keywords)) return [];
  return [...new Set(keywords
    .filter((keyword: string) => typeof keyword === "string")
    .map((keyword: string) => keyword.trim())
    .filter(Boolean))];
}

function searchableToolText(tool: Record<string, any>) {
  return [
    tool.name,
    tool.description,
    tool.category,
    ...(tool.keywords || []),
    ...(tool.input || []),
    ...(tool.output || [])
  ].filter(Boolean).join(" ").toLowerCase();
}

export function rankToolMatches(tools: Record<string, any>[], query: string) {
  const terms = String(query || "").toLowerCase().match(/[\p{L}\p{N}_-]+/gu) || [];
  if (!terms.length) return [];
  return tools.map((tool) => {
    const name = String(tool.name || "").toLowerCase();
    const category = String(tool.category || "").toLowerCase();
    const keywords = (tool.keywords || []).map((keyword: string) => String(keyword).toLowerCase());
    const haystack = searchableToolText(tool);
    let score = 0;
    for (const term of terms) {
      if (keywords.includes(term)) score += 12;
      else if (name === term) score += 10;
      else if (name.includes(term)) score += 7;
      else if (category === term) score += 6;
      else if (haystack.includes(term)) score += 2;
    }
    return { tool, score };
  }).filter((match) => match.score > 0)
    .sort((left, right) => right.score - left.score || left.tool.name.localeCompare(right.tool.name));
}

function formatSemanticMetadata(tool: Record<string, any>) {
  return [
    "Semantic metadata:",
    `- category: ${tool.category || "none"}`,
    `- keywords: ${tool.keywords?.length ? tool.keywords.join(", ") : "none"}`
  ].join("\n");
}

function formatToolDependencies(tool: RegisteredTool, tools: Map<string, RegisteredTool>) {
  const dependencies = Object.entries(tool.toolDependencies || {});
  if (!dependencies.length) return null;
  const lines = dependencies.map(([name, range]) => {
    const issue = inspectToolDependencies(tools, tool.name).find((item) => item.dependency === name);
    return `- ${name}@${range}: ${issue ? issue.type : "ready"}`;
  });
  return `Tool dependencies:\n${lines.join("\n")}`;
}

async function fileFingerprint(file: string) {
  try {
    const stats = await stat(file, { bigint: true });
    return `${stats.ino}:${stats.size}:${stats.mtimeNs}`;
  } catch (error) {
    if ((error as ArisaError)?.code === "ENOENT") return "missing";
    throw error;
  }
}

async function toolEntryFingerprint(manifestPath: string, localConfigPath: string, globalConfigPath: string | null) {
  const files = globalConfigPath && globalConfigPath !== localConfigPath
    ? [manifestPath, localConfigPath, globalConfigPath]
    : [manifestPath, localConfigPath];
  return (await Promise.all(files.map(fileFingerprint))).join("|");
}

async function readOfficialToolNames() {
  const baselinesDir = getOfficialToolBaselinesDir();
  try {
    const entries = await readdir(baselinesDir, { withFileTypes: true });
    return new Set(entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name.slice(0, -5)));
  } catch (error) {
    if ((error as ArisaError)?.code === "ENOENT") return new Set();
    throw error;
  }
}

export class ToolRegistry {
  logger;
  helpTimeoutMs;
  runTimeoutMs;
  killGraceMs;
  tools;
  entryCache: EntryCache;
  skillRegistry;
  usageStore;
  resolveOfficialToolNames;
  executionGovernor;
  memoryPollIntervalMs;
  concurrentExecutions;

  constructor({
    logger,
    usageStore = new ToolUsageStore(),
    resolveOfficialToolNames = readOfficialToolNames,
    helpTimeoutMs = defaultToolHelpTimeoutMs,
    runTimeoutMs = defaultToolRunTimeoutMs,
    killGraceMs = defaultToolKillGraceMs,
    executionPolicy,
    executionGovernor
  }: {
    logger?: Logger;
    usageStore?: ToolUsageStore;
    resolveOfficialToolNames?: typeof readOfficialToolNames;
    helpTimeoutMs?: number;
    runTimeoutMs?: number;
    killGraceMs?: number;
    executionPolicy?: Record<string, any>;
    executionGovernor?: WeightedResourceGovernor;
  } = {}) {
    this.logger = logger;
    this.helpTimeoutMs = positiveDuration(helpTimeoutMs, defaultToolHelpTimeoutMs);
    this.runTimeoutMs = positiveDuration(runTimeoutMs, defaultToolRunTimeoutMs);
    this.killGraceMs = positiveDuration(killGraceMs, defaultToolKillGraceMs);
    this.tools = new Map<string, RegisteredTool>();
    // Parsed entries keyed by tool directory; reused while manifest and config files are unchanged.
    this.entryCache = new Map();
    this.skillRegistry = new SkillRegistry();
    this.usageStore = usageStore;
    this.resolveOfficialToolNames = resolveOfficialToolNames;
    this.executionGovernor = executionGovernor || new WeightedResourceGovernor({
      policy: executionPolicy,
      logger
    });
    this.memoryPollIntervalMs = normalizeToolExecutionPolicy(executionPolicy).toolMemoryPollIntervalMs;
    this.concurrentExecutions = new Map<string, ReturnType<ToolRegistry["runOnce"]>>();
  }

  async readToolEntry(toolDir: string, manifestPath: string, localConfigPath: string) {
    const manifest: ToolManifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const defaults = parseConfigModule(await readFile(localConfigPath, "utf8"));
    const configPath = getToolConfigPath(manifest.name);
    // The global config file is usually the tool's own config.js, which was just parsed as defaults.
    const config = configPath === localConfigPath
      ? { ...defaults }
      : await loadToolConfig(manifest.name, defaults);
    return {
      ...manifest,
      toolDependencies: normalizeToolDependencies(manifest.toolDependencies),
      execution: normalizeToolExecution(manifest.execution),
      category: normalizeCategory(manifest.category),
      keywords: normalizeKeywords(manifest.keywords),
      skillHints: this.skillRegistry.normalizeHints(manifest),
      dir: toolDir,
      entry: path.join(toolDir, manifest.entry || "index.js"),
      localConfigPath,
      configPath,
      defaults,
      config
    };
  }

  async buildSnapshot() {
    const snapshot = new Map<string, RegisteredTool>();
    const entryCache: EntryCache = new Map();
    let entries: import("node:fs").Dirent[] = [];
    try {
      entries = await readdir(userToolsRoot, { withFileTypes: true });
    } catch {
      this.logger?.log("tools", `tools directory not found: ${userToolsRoot}`);
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const toolDir = path.join(userToolsRoot, entry.name);
      const manifestPath = path.join(toolDir, "tool.manifest.json");
      const configPath = path.join(toolDir, "config.js");
      try {
        // Fingerprint before reading so a concurrent edit is picked up by the next load.
        const cached = this.entryCache.get(toolDir);
        const globalConfigPath = cached ? getToolConfigPath(cached.tool.name) : null;
        const fingerprint = await toolEntryFingerprint(manifestPath, configPath, globalConfigPath);
        const tool = cached?.fingerprint === fingerprint
          ? cached.tool
          : await this.readToolEntry(toolDir, manifestPath, configPath);
        if (snapshot.has(tool.name)) continue;
        entryCache.set(toolDir, { fingerprint, tool });
        snapshot.set(tool.name, tool);
      } catch {
        // ignore invalid tool dirs in v1
      }
    }
    this.entryCache = entryCache;
    return snapshot;
  }

  async load() {
    const snapshot = await this.buildSnapshot();
    this.tools = snapshot;
    this.logger?.log("tools", `loaded ${snapshot.size} tool(s)`);
  }

  list() {
    return [...this.tools.values()].map((tool) => ({
      name: tool.name,
      version: typeof tool.version === "string" ? tool.version : null,
      packageDigest: typeof tool.packageDigest === "string" ? tool.packageDigest : null,
      requirements: requirementNames(tool.requirements),
      toolDependencies: tool.toolDependencies || {},
      description: tool.description,
      input: tool.input,
      output: tool.output,
      configSchema: tool.configSchema || {},
      category: tool.category,
      keywords: tool.keywords || [],
      skillHints: tool.skillHints || []
    }));
  }

  search(query: string) {
    return rankToolMatches(this.list(), query).map(({ tool, score }) => ({ ...tool, score }));
  }

  async listWithRuntime(chatId: ChatId | null = null) {
    return Promise.all(this.list().map(async (listedTool) => {
      const daemon = this.get(listedTool.name)?.daemon;
      if (!daemon) return listedTool;
      if (daemon.scope === "chat" && (chatId == null || chatId === "")) {
        throw new Error(`Daemon status for ${listedTool.name} requires chatId`);
      }
      const scope = daemon.scope === "chat"
        ? { type: "chat", chatId: chatId! }
        : { type: "global" };
      return {
        ...listedTool,
        daemon: {
          scope: daemon.scope,
          autoStart: Boolean(daemon.autoStart),
          health: daemon.health || null,
          runtime: await readDaemonDiagnostic({
            toolName: listedTool.name,
            scope,
            autoStart: daemon.autoStart
          })
        }
      };
    }));
  }

  get(name: string) {
    return this.tools.get(name) || null;
  }

  async help(name: string) {
    const tool = this.get(name);
    if (!tool) throw new Error(`Tool not found: ${name}`);
    const lease = await this.executionGovernor.acquire(tool.execution, `${name}:help`);
    try {
      const execution = executionForLease(tool.execution, lease);
      const nodeArgs = [
        ...(execution?.maxHeapMb ? [`--max-old-space-size=${execution!.maxHeapMb}`] : []),
        tool.entry,
        "--help"
      ];
      const invocation = isolatedToolProcessInvocation(nodeArgs, execution);
      const result = await runToolHelpProcess(invocation.command, invocation.args, {
        cwd: tool.dir,
        env: toolProcessEnv(),
        timeoutMs: this.helpTimeoutMs,
        killGraceMs: this.killGraceMs,
        maxOutputBytes: execution?.maxOutputBytes || daemonConfigDefaults.ipcFrameBytes,
        maxRssMb: invocation.isolated ? null : execution?.maxMemoryMb,
        memoryPollIntervalMs: this.memoryPollIntervalMs,
        label: `Tool help for ${name}`
      });
      const help = result.stdout || result.stderr;
      const skills = await this.resolveSkills(name);
      const sections = [
        help.trimEnd(),
        formatSemanticMetadata(tool),
        formatToolDependencies(tool, this.tools)
      ];
      if (skills.length) {
        const skillHelp = skills.map((item) => [
          `- ${item.name}${item.when ? ` (${item.when})` : ""}`,
          item.description ? `  ${item.description}` : null,
          item.found ? `  path: ${item.path}` : "  warning: skill not found"
        ].filter(Boolean).join("\n")).join("\n");
        sections.push(`Assigned skills:\n${skillHelp}`);
      }
      lease.release({ success: result.code === 0 });
      return `${sections.filter(Boolean).join("\n\n")}\n`;
    } catch (error) {
      lease.release({ memoryLimited: (error as ArisaError)?.code === "TOOL_PROCESS_MEMORY_LIMIT" });
      throw error;
    }
  }

  async resolveSkills(name: string) {
    const tool = this.get(name);
    if (!tool) throw new Error(`Tool not found: ${name}`);
    const hints = await this.skillRegistry.resolveHints(tool.skillHints || []);
    return hints.map((hint) => ({
      name: hint.name,
      when: hint.when,
      found: hint.found,
      description: hint.skill?.description || "",
      path: hint.skill?.path || "",
      content: hint.skill?.content || ""
    }));
  }

  async resolveConfigForChat(name: string, chatId: ChatId | null) {
    const tool = this.get(name);
    if (!tool) throw new Error(`Tool not found: ${name}`);
    if (chatId == null) return tool.config || {};
    return loadToolConfig(name, tool.defaults || {}, chatId);
  }

  async setConfig(name: string, field: string, value: string, chatId: ChatId | null = null) {
    const tool = this.get(name);
    if (!tool) throw new Error(`Tool not found: ${name}`);
    const current = chatId != null
      ? await this.resolveConfigForChat(name, chatId)
      : { ...(tool.config || {}) };
    current[field] = value;
    const configPath = await writeToolConfig(name, current, chatId);
    if (chatId == null) {
      tool.config = current;
      tool.configPath = configPath;
    }
    return { ok: true, tool: name, field, configPath };
  }

  dependencyIssues(name: string | null = null) {
    return inspectToolDependencies(this.tools, name);
  }

  async usage(chatId: ChatId | null) {
    const [counts, officialNames] = await Promise.all([
      this.usageStore.counts(chatId),
      this.resolveOfficialToolNames()
    ]);
    const names = new Set([
      ...this.list().map((tool) => tool.name),
      ...Object.keys(counts)
    ]);
    return [...names]
      .map((name) => ({ name, count: counts[name] || 0, official: officialNames.has(name) }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  async run(invocation: Parameters<ToolRegistry["runOnce"]>[0]): Promise<import("./tool-result.js").ToolResult> {
    const tool = this.get(invocation.name);
    if (!tool?.execution?.deduplicateConcurrent) return this.runOnce(invocation);
    const key = concurrentExecutionKey(invocation.name, invocation.chatId, invocation.request);
    const active = this.concurrentExecutions.get(key);
    if (active) {
      this.logger?.log("tools", `joined concurrent duplicate ${invocation.name}`);
      return active;
    }
    const execution = this.runOnce(invocation);
    this.concurrentExecutions.set(key, execution);
    try {
      return await execution;
    } finally {
      if (this.concurrentExecutions.get(key) === execution) this.concurrentExecutions.delete(key);
    }
  }

  async runOnce({ name, request, chatId = null, onEvent = null }: {
    name: string;
    request: Record<string, any>;
    chatId?: ChatId | null;
    onEvent?: ((event: Record<string, any>) => void) | null;
  }) {
    const tool = this.get(name);
    if (!tool) throw new Error(`Tool not found: ${name}`);
    const dependencyIssue = this.dependencyIssues(name)[0];
    if (dependencyIssue) {
      const version = dependencyIssue.installedVersion ? `; installed ${dependencyIssue.installedVersion}` : "";
      throw new Error(`Tool dependency ${dependencyIssue.type}: ${dependencyIssue.tool} requires ${dependencyIssue.dependency}@${dependencyIssue.range || "valid"}${version}`);
    }
    await this.usageStore.record(chatId, name).catch((error) => {
      this.logger?.error("tools", `could not record ${name} usage: ${(error as ArisaError)?.message || String(error)}`);
    });
    const tmpDir = chatId != null ? getChatToolTmpDir(chatId, name) : getToolTmpDir(name);
    const requestFile = path.join(tmpDir, `.request-${Date.now()}-${randomUUID()}.json`);
    let lease = null;
    let leaseOutcome = {};
    let result;
    try {
      const admissionScope = declaredDaemonScope(tool, chatId);
      let admission: ReturnType<typeof readyDaemonAdmission> = {};
      if (admissionScope) {
        const diagnostic = await readDaemonDiagnostic({
          toolName: name,
          scope: admissionScope,
          autoStart: Boolean(tool.daemon!.autoStart)
        }).catch(() => null);
        admission = readyDaemonAdmission(tool, diagnostic);
        if (admission.ignoreWorkerRss) this.logger?.log("tools", `reusing ready ${name} daemon without worker RSS spawn admission`);
      }
      lease = await this.executionGovernor.acquire(tool.execution, name, admission);
      this.logger?.log("tools", `running ${name}`);
      await mkdir(tmpDir, { recursive: true });
      const skills = await this.resolveSkills(name);
      const enrichedRequest = { ...request, chatId, skills };
      const runtimeScope = nativeDaemonScope(tool, chatId);
      if (runtimeScope) {
        const runtime = createDaemonRuntime({
          toolName: name,
          entryPath: tool.entry,
          scope: runtimeScope,
          startupContext: runtimeScope.type === "chat" ? { chatId: String(chatId) } : {},
          autoStart: Boolean(tool.daemon!.autoStart)
        });
        result = await runtime.submit(enrichedRequest, { onEvent });
      } else {
        await writeFile(requestFile, `${JSON.stringify(enrichedRequest, null, 2)}\n`, "utf8");
        const execution = executionForLease(tool.execution, lease);
        const nodeArgs = [
          ...(execution?.maxHeapMb ? [`--max-old-space-size=${execution!.maxHeapMb}`] : []),
          tool.entry,
          "run",
          "--request-file",
          requestFile
        ];
        const processInvocation = isolatedToolProcessInvocation(nodeArgs, execution);
        if (processInvocation.isolated) {
          this.logger?.log("tools", `${name} isolated at ${execution!.maxMemoryMb} MiB total memory (${execution!.maxHeapMb} MiB heap)`);
        }
        const processResult = await runToolProcess(processInvocation.command, processInvocation.args, {
          cwd: tool.dir,
          env: toolProcessEnv(),
          onEvent,
          parserName: name,
          maxFrameBytes: daemonConfigDefaults.ipcFrameBytes,
          maxOutputBytes: tool.execution?.maxOutputBytes || daemonConfigDefaults.ipcFrameBytes,
          timeoutMs: this.runTimeoutMs,
          killGraceMs: this.killGraceMs,
          maxRssMb: processInvocation.isolated ? null : execution?.maxMemoryMb,
          memoryPollIntervalMs: this.memoryPollIntervalMs,
          label: `Tool run for ${name}`
        });
        if (processResult.stderr.trim()) {
          this.logger?.log("tools", `${name} stderr: ${processResult.stderr.trim()}`);
        }
        if (processResult.code !== 0) {
          const memoryLimited = /heap limit|heap out of memory|allocation failed.*memory|memory cgroup out of memory|\bkilled\b/i.test(processResult.stderr)
            || (processInvocation.isolated && [9, 134, 137].includes(processResult.code!));
          const error: ArisaError = new Error(memoryLimited
            ? `Tool ${name} exceeded its isolated memory limit`
            : `Tool ${name} exited with code ${processResult.code}`);
          error.code = memoryLimited ? "TOOL_PROCESS_MEMORY_LIMIT" : "TOOL_PROCESS_EXIT";
          throw error;
        }
        result = processResult.parsed.mode === "ndjson"
          ? processResult.parsed.result
          : JSON.parse(processResult.parsed.output);
      }
      const normalized = normalizeToolResult(name, result);
      leaseOutcome = { success: normalized.ok !== false };
      if (normalized.ok === false) {
        this.logger?.log("tools", `${name} -> ${normalized.status || "error"}: ${normalized.error || "unknown error"}`);
      } else {
        this.logger?.log("tools", `${name} -> ok`);
      }
      return normalized;
    } catch (error) {
      leaseOutcome = { memoryLimited: (error as ArisaError)?.code === "TOOL_PROCESS_MEMORY_LIMIT" };
      if ((error as ArisaError)?.code === "TOOL_RESOURCE_PRESSURE") {
        return normalizeToolResult(name, {
          ok: false,
          status: "retryable",
          error: (error as Error).message,
          resolution: {
            type: "retry_later",
            retry: true,
            message: "The tool was not started. Retry after host memory pressure falls."
          }
        });
      }
      if (["TOOL_PROCESS_TIMEOUT", "TOOL_OUTPUT_LIMIT", "TOOL_PROCESS_MEMORY_LIMIT", "TOOL_PROCESS_MEMORY_WATCH", "TOOL_PROCESS_EXIT"].includes((error as ArisaError)?.code!)) {
        return normalizeToolResult(name, {
          ok: false,
          status: "outcome_uncertain",
          error: (error as Error).message,
          resolution: {
            type: "status_check_required",
            retry: false,
            message: "The isolated tool process ended without a confirmed result. Check external state before retrying."
          }
        });
      }
      return normalizeToolResult(name, {
        ok: false,
        error: (error as ArisaError)?.message || `Invalid tool response for ${name}`
      });
    } finally {
      lease?.release(leaseOutcome);
      await unlink(requestFile).catch(() => {});
      await rmdir(tmpDir).catch(() => {});
      if (chatId != null) {
        await rmdir(path.dirname(tmpDir)).catch(() => {});
        await rmdir(path.dirname(path.dirname(tmpDir))).catch(() => {});
      }
    }
  }
}
