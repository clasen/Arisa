import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const name = "inventory";
const checks = {
  config: { stock: 42 },
  request: { args: { sku: "lima" } },
  expected: { count: 42 },
  invalid: { args: {} }
};

async function lab(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "arisa builder "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "personal");
  const active = path.join(root, "separate");
  const skill = path.join(active, "skills/tool-builder");
  await mkdir(home);
  await cp(path.resolve(import.meta.dirname, ".."), skill, { recursive: true });
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, ARISA_HOME: active,
    ARISA_PACKAGE_DIR: path.resolve(import.meta.dirname, "../../../package"),
    BUILDER_SENTINEL: "must stay outside verification"
  };
  const run = async (command, value, overrides) => {
    const { stdout } = await exec(process.execPath, [path.join(skill, "scripts/build.mjs"), command, value], {
      cwd: home, env: { ...env, ...overrides }
    });
    return JSON.parse(stdout);
  };
  return { active, home, run, destination: path.join(active, "tools", name) };
}

async function prepare({ run, destination, home }) {
  const stage = await run("stage", name);
  const manifest = { name, entry: "index.js", description: "Inventory check", input: ["text/plain"], output: ["application/json"], configSchema: { stock: { required: true } } };
  const source = `
    import fs from "node:fs";
    import path from "node:path";
    import { pathToFileURL } from "node:url";
    if (fs.existsSync(${JSON.stringify(destination)}) || process.env.HOME === ${JSON.stringify(home)} || process.env.BUILDER_SENTINEL) process.exit(1);
    if (process.argv.includes("--help")) console.log("Read inventory");
    else {
      const { loadToolConfig } = await import(pathToFileURL(path.join(process.env.ARISA_PACKAGE_DIR, "src/core/tools/tool-config.js")));
      const request = JSON.parse(fs.readFileSync(process.argv.at(-1)));
      const config = await loadToolConfig("inventory", {}, request.chatId);
      fs.writeFileSync(path.join(process.env.HOME, "side-effect"), "test");
      const result = config.stock == null ? {ok:false,missingConfig:["stock"]} :
        request.args?.sku ? {ok:true, output:{count:config.stock}} : {ok:false,error:"Missing SKU"};
      console.log(JSON.stringify(result));
    }`;
  await writeFile(path.join(stage.packageDir, "package.json"), '{"type":"module"}');
  await writeFile(path.join(stage.packageDir, "tool.manifest.json"), JSON.stringify(manifest));
  await writeFile(path.join(stage.packageDir, "config.js"), "export default {};");
  await writeFile(path.join(stage.packageDir, "index.js"), source);
  return stage;
}

test("checks in a separate home before activating only the verified package", async t => {
  const setup = await lab(t);
  const stage = await prepare(setup);
  await writeFile(stage.checksFile, JSON.stringify(checks));
  const installed = await setup.run("verify-install", stage.id);
  assert.equal(installed.installed, setup.destination);
  await assert.rejects(readdir(path.join(setup.home, ".arisa")), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(setup.home, "side-effect")), { code: "ENOENT" });
  assert.deepEqual((await readdir(setup.active)).sort(), ["skills", "state", "tools"]);
  assert.deepEqual((await readdir(setup.destination)).sort(), ["config.js", "index.js", "package.json", "tool.manifest.json"]);
  assert.equal(await readFile(path.join(setup.destination, "config.js"), "utf8"), "export default {};");
  await assert.rejects(setup.run("stage", name), /already exists/);
});

test("a missing check, incorrect output or successful invalid request blocks installation", async t => {
  const setup = await lab(t);
  const stage = await prepare(setup);
  const install = () => setup.run("verify-install", stage.id);
  await assert.rejects(install(), /checks.json/);
  await writeFile(stage.checksFile, JSON.stringify({ ...checks, expected: { count: 0 } }));
  await assert.rejects(install(), /output mismatch/i);
  await writeFile(stage.checksFile, JSON.stringify({ ...checks, invalid: { args: { sku: "other" } } }));
  await assert.rejects(install(), /invalid request/i);
  await assert.rejects(readdir(setup.destination), { code: "ENOENT" });
});

test("refuses ambiguous homes, escaped paths, symlinks and concurrent installs", async t => {
  const setup = await lab(t);
  await assert.rejects(setup.run("stage", name, { ARISA_HOME: setup.home }), /active Arisa home/i);
  await assert.rejects(setup.run("stage", "../outside"), /invalid tool name/i);
  await assert.rejects(setup.run("verify-install", "../outside"), /invalid stage/i);
  const stage = await prepare(setup);
  await writeFile(stage.checksFile, JSON.stringify(checks));
  await symlink(setup.home, path.join(stage.packageDir, "link"));
  await assert.rejects(setup.run("verify-install", stage.id), /symlink/i);
  await mkdir(setup.destination, { recursive: true });
  await assert.rejects(setup.run("verify-install", stage.id), /already exists/);
  assert.deepEqual(await readdir(setup.destination), []);
});

test("rejects a tool that hides missing configuration in a second chat", async t => {
  const setup = await lab(t);
  const stage = await prepare(setup);
  await writeFile(stage.checksFile, JSON.stringify(checks));
  const file = path.join(stage.packageDir, "index.js");
  const code = await readFile(file, "utf8");
  await writeFile(file, code.replace('missingConfig:["stock"]', 'missingConfig:[]'));
  await assert.rejects(setup.run("verify-install", stage.id), /missing configuration/i);
  await assert.rejects(readdir(setup.destination), { code: "ENOENT" });
});

test("an error printed by --help cannot pass as usage documentation", async t => {
  const setup = await lab(t);
  const stage = await prepare(setup);
  await writeFile(stage.checksFile, JSON.stringify(checks));
  const file = path.join(stage.packageDir, "index.js");
  const code = await readFile(file, "utf8");
  for (const exitCode of [1, 0]) {
    const broken = `console.log(JSON.stringify({ok:false,error:"Help failed"}));process.exit(${exitCode});`;
    await writeFile(file, code.replace('console.log("Read inventory");', '{' + broken + '}'));
    await assert.rejects(setup.run("verify-install", stage.id), /--help failed/);
    await assert.rejects(readdir(setup.destination), { code: "ENOENT" });
  }
});
