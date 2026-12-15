import type { ChatId } from "../types.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getToolConfigPath, getChatToolConfigPath } from "../../platform/paths.js";

export function parseConfigModule(source: string) {
  const normalized = source.replace(/^export\s+default/, "return");
  return new Function(normalized)();
}

export function serializeConfigModule(config: Record<string, any>) {
  const lines = Object.entries(config).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`);
  return `export default {\n${lines.join(",\n")}\n};\n`;
}

export async function readConfigModule(filePath: string, fallback: Record<string, any> = {}) {
  try {
    const source = await readFile(filePath, "utf8");
    return parseConfigModule(source);
  } catch {
    return fallback;
  }
}

export async function loadToolConfig(toolName: string, defaults: Record<string, any> = {}, chatId: ChatId | null = null) {
  const globalPath = getToolConfigPath(toolName);
  const globalStored = await readConfigModule(globalPath, {});
  const merged = { ...defaults, ...globalStored };

  if (chatId == null) return merged;

  const chatPath = getChatToolConfigPath(chatId, toolName);
  const chatStored = await readConfigModule(chatPath, {});
  return { ...merged, ...chatStored };
}

export async function writeToolConfig(toolName: string, config: Record<string, any>, chatId: ChatId | null = null) {
  const configPath = chatId != null
    ? getChatToolConfigPath(chatId, toolName)
    : getToolConfigPath(toolName);
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(configPath, serializeConfigModule(config), "utf8");
  return configPath;
}
