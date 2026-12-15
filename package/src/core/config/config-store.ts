import type { ArisaConfig } from "./config-defaults.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { configFile } from "../../platform/paths.js";
import { applyConfigDefaults } from "./config-defaults.js";

export function prepareConfigForSave(config: ArisaConfig) {
  return applyConfigDefaults(config);
}

export async function loadConfig() {
  const raw = await readFile(configFile, "utf8");
  return applyConfigDefaults(JSON.parse(raw));
}

export async function saveConfig(config: ArisaConfig) {
  await mkdir(path.dirname(configFile), { recursive: true });
  await writeFile(configFile, `${JSON.stringify(prepareConfigForSave(config), null, 2)}\n`, "utf8");
}

export async function updateConfig(mutator: (config: ArisaConfig) => void | Promise<void>) {
  const config = await loadConfig();
  await mutator(config);
  await saveConfig(config);
  return config;
}
