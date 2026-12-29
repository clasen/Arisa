import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import config from "../config.mjs";

const importCore = file => import(pathToFileURL(path.join(process.env.ARISA_PACKAGE_DIR, "src", file)));
const manifest = "tool.manifest.json";

async function checkDirectory(dir) {
  if (!(await lstat(dir)).isDirectory()) throw new Error("Expected a directory without symlinks");
}

async function checkDestination(paths, name) {
  const destination = paths.getToolDir(name);
  try {
    await lstat(destination);
    throw new Error("Tool directory already exists");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return destination;
}

async function snapshot(dir) {
  await checkDirectory(dir);
  const files = [];
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) throw new Error("Symlinks and special files are not allowed");
    const file = path.join(entry.parentPath, entry.name);
    files.push([path.relative(dir, file), await readFile(file, "base64")]);
  }
  return files;
}

async function materialize(dir, files) {
  await mkdir(dir);
  for (const [relative, bytes] of files) {
    const file = path.resolve(dir, relative);
    if (!file.startsWith(dir + path.sep)) throw new Error("Invalid package path");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes, { encoding: "base64", flag: "wx" });
  }
}

async function verify(paths) {
  const { name, files, checks } = JSON.parse(readFileSync(0, "utf8"));
  const { request, expected, invalid, config: settings = {} } = checks;
  const object = value => value && typeof value === "object" && !Array.isArray(value);
  if (![request, expected, invalid, settings].every(object) || !Object.keys(expected).length || isDeepStrictEqual(request, invalid)) {
    throw new Error("Provide request, nonempty expected output and a distinct invalid request");
  }
  await mkdir(paths.arisaHomeDir);
  await mkdir(paths.toolsDir);
  await materialize(paths.getToolDir(name), files);
  const { ToolRegistry } = await importCore("core/tools/tool-registry.js");
  const registry = new ToolRegistry({ runTimeoutMs: config.checkTimeoutMs });
  await registry.load();
  const tool = registry.get(name);
  if (!tool || !registry.search(name).some(item => item.name === name)) throw new Error("Tool discovery failed");
  if (tool.daemon || tool.entry !== path.join(paths.getToolDir(name), "index.js")) throw new Error("Expected a standalone index.js tool");
  const chatId = "1";
  for (const [key, value] of Object.entries(settings)) {
    if (!Object.hasOwn(tool.configSchema, key)) throw new Error("Undeclared test configuration");
    await registry.setConfig(name, key, value, chatId);
  }
  // The registry formats stderr as help even when the process exits unsuccessfully.
  const help = spawnSync(process.execPath, [tool.entry, "--help"], {
    cwd: tool.dir, encoding: "utf8", timeout: config.checkTimeoutMs
  });
  if (help.status !== 0 || !help.stdout.trim() ||
      (help.stdout.trimStart().startsWith("{") && JSON.parse(help.stdout).ok === false)) {
    throw new Error("--help failed. Print usage on stdout and exit successfully");
  }
  const result = await registry.run({ name, chatId, request });
  if (!result.ok) throw new Error("Valid request failed");
  if (!Object.entries(expected).every(([key, value]) => isDeepStrictEqual(result.output[key], value))) {
    throw new Error("Output mismatch. Compare expected fields directly with result.output, without an output wrapper");
  }
  const rejected = await registry.run({ name, chatId, request: invalid });
  if (rejected.ok !== false || rejected.status !== "failed" || !rejected.error || "rawResult" in rejected) {
    throw new Error("Tool must reject the invalid request explicitly");
  }
  const required = Object.keys(settings).filter(key => tool.configSchema[key].required);
  if (required.length) {
    const other = await registry.run({ name, chatId: "2", request });
    if (other.ok || other.status !== "needs_config" || !Array.isArray(other.missingConfig) ||
        !required.every(key => other.missingConfig.includes(key))) {
      throw new Error("An unconfigured chat must report missing configuration via toolNeedsConfig({ tool, missingConfig })");
    }
  }
  console.log("verified");
}

async function validateCandidate(payload) {
  const home = await mkdtemp(path.join(os.tmpdir(), "arisa-verify-"));
  try {
    const result = spawnSync(process.execPath, [import.meta.filename, "check"], {
      cwd: home,
      env: {
        PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: home, TMP: home, TEMP: home,
        ARISA_HOME: path.join(home, "instance"), ARISA_PACKAGE_DIR: process.env.ARISA_PACKAGE_DIR
      },
      input: JSON.stringify(payload), encoding: "utf8", timeout: config.verificationTimeoutMs
    });
    if (result.error) throw result.error;
    if (result.status !== 0 || result.stdout.trim() !== "verified") {
      throw new Error(result.stderr.trim() || "Isolated verification failed");
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function build(paths, action, value) {
  const active = await realpath(paths.arisaHomeDir);
  if (active !== path.resolve(import.meta.dirname, "../../..")) throw new Error("Skill is outside the active Arisa home");
  const root = paths.getToolTmpDir("tool-builder");
  const ensureStageRoot = async () => {
    let current = paths.arisaHomeDir;
    for (const part of path.relative(current, root).split(path.sep)) {
      current = path.join(current, part);
      await mkdir(current, { recursive: true });
      await checkDirectory(current);
    }
  };
  if (action === "stage") {
    await checkDestination(paths, value);
    await ensureStageRoot();
    const dir = await mkdtemp(path.join(root, value + "-"));
    const packageDir = path.join(dir, "package");
    await mkdir(packageDir);
    return { id: path.basename(dir), packageDir, checksFile: path.join(dir, "checks.json") };
  }
  if (action !== "verify-install") throw new Error("Use stage <name> or verify-install <id>");
  const match = /^([a-z0-9-]+)-[a-zA-Z0-9]{6}$/.exec(value);
  if (!match) throw new Error("Invalid stage id");
  const name = match[1];
  const destination = await checkDestination(paths, name);
  await ensureStageRoot();
  const dir = path.join(root, value);
  await checkDirectory(dir);
  const checksFile = path.join(dir, "checks.json");
  if (!(await lstat(checksFile)).isFile()) throw new Error("Expected a regular checks.json file");
  const checks = JSON.parse(await readFile(checksFile, "utf8"));
  const files = await snapshot(path.join(dir, "package"));
  for (const file of [manifest, "package.json", "config.js", "index.js"]) {
    if (!files.some(([relative]) => relative === file)) throw new Error("Missing " + file);
  }
  // Validate and publish the same bytes, with the discovery manifest written last.
  files.sort(([a], [b]) => Number(a === manifest) - Number(b === manifest));
  await validateCandidate({ name, files, checks });
  await mkdir(paths.toolsDir, { recursive: true });
  await checkDirectory(paths.toolsDir);
  await materialize(destination, files);
  await rm(dir, { recursive: true });
  return { verified: true, installed: destination };
}

try {
  if (!path.isAbsolute(process.env.ARISA_PACKAGE_DIR || "")) throw new Error("Missing absolute ARISA_PACKAGE_DIR");
  const paths = await importCore("runtime/paths.js");
  const [action, value] = process.argv.slice(2);
  if (action === "check") await verify(paths);
  else console.log(JSON.stringify(await build(paths, action, value)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
