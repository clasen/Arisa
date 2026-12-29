import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { arisaHomeDir, arisaPackageDir, getToolDir, stateDir } from "../src/runtime/paths.js";
import { installBundledOfficialTool, verifyOfficialToolTree } from "../src/core/tools/official-tool-installer.js";
import { resolveToolDependencyPlan } from "../src/core/tools/tool-dependencies.js";

const bundled = path.join(arisaPackageDir, "bundled");
const { essential, skills } = JSON.parse(await readFile(path.join(bundled, "index.json"), "utf8"));

async function metadata(file) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function ensureTool(name, approved) {
  if (!essential.some(tool => tool.name === name)) throw new Error("Unknown essential tool");
  const destination = getToolDir(name);
  if (await metadata(destination)) {
    const manifest = JSON.parse(await readFile(path.join(destination, "tool.manifest.json"), "utf8"));
    if (manifest.name !== name) throw new Error("Installed tool name mismatch");
    return { status: "installed", name };
  }
  const lock = JSON.parse(await readFile(path.join(arisaPackageDir, "src/official-tools.lock.json"), "utf8"));
  for (const dependency of resolveToolDependencyPlan(lock.tools, name)) {
    const entry = essential.find(tool => tool.name === dependency);
    if (entry?.footprint !== "Low" && !approved && !await metadata(getToolDir(dependency))) {
      throw new Error(`Confirmation required for ${dependency}`);
    }
  }
  return installBundledOfficialTool(name);
}

async function ensureSkill(name) {
  if (!Object.hasOwn(skills, name)) throw new Error("Unknown bundled skill");
  const parent = path.join(arisaHomeDir, "skills");
  const destination = path.join(parent, name);
  const file = path.join(destination, "SKILL.md");
  const baseline = path.join(stateDir, "bundled-skills", name + ".json");
  await mkdir(parent, { recursive: true });
  if (!(await lstat(parent)).isDirectory()) throw new Error("Expected a local skills directory");
  const existing = await metadata(destination);
  if (existing) {
    if (!existing.isDirectory() || !(await metadata(file))?.isFile()) throw new Error("Invalid local skill");
    if (!await metadata(baseline)) return { status: "customized", file };
    const previous = JSON.parse(await readFile(baseline, "utf8"));
    try {
      await verifyOfficialToolTree(destination, previous);
    } catch {
      return { status: "customized", file };
    }
    if (JSON.stringify(previous) === JSON.stringify(skills[name])) return { status: "installed", file };
  }

  const scratch = await mkdtemp(path.join(parent, ".install-"));
  const stage = path.join(scratch, "stage");
  const backup = path.join(scratch, "previous");
  try {
    await cp(path.join(bundled, "skills", name), stage, { recursive: true });
    await verifyOfficialToolTree(stage, skills[name]);
    await mkdir(path.dirname(baseline), { recursive: true });
    if (existing) await rename(destination, backup);
    try {
      await rename(stage, destination);
    } catch (error) {
      if (existing) await rename(backup, destination);
      throw error;
    }
    await writeFile(baseline, JSON.stringify(skills[name]));
    if (existing) await rm(backup, { recursive: true });
    return { status: existing ? "updated" : "installed", file };
  } finally {
    if (!await metadata(backup)) await rm(scratch, { recursive: true, force: true });
  }
}

const [action, name, approval] = process.argv.slice(2);
try {
  let result;
  if (action === "essential") result = essential;
  else if (action === "tool") result = await ensureTool(name, approval === "approved");
  else if (action === "skill") result = await ensureSkill(name);
  else throw new Error("Expected essential, tool or skill");
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
