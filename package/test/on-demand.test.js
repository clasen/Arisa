import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const script = path.join(root, "scripts/on-demand.mjs");

async function instance(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), "arisa-demand-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const active = path.join(home, "instance");
  const lock = JSON.parse(await readFile(path.join(root, "src/official-tools.lock.json"), "utf8"));
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, ARISA_HOME: active, ARISA_PACKAGE_DIR: root,
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "url." + pathToFileURL(path.dirname(root)).href + ".insteadOf",
    GIT_CONFIG_VALUE_0: lock.repository, GIT_ALLOW_PROTOCOL: "file"
  };
  const run = async (...args) => JSON.parse((await exec(process.execPath, [script, ...args], { env, cwd: home })).stdout);
  return { home, active, run, env };
}

test("essential discovery and gated requests do not install anything", async t => {
  const { active, run } = await instance(t);
  const entries = await run("essential");
  assert.ok(entries.some(entry => entry.name === "schedule-agent-task"));
  await assert.rejects(run("tool", "gmail-workspace"), /confirmation required/i);
  await assert.rejects(run("tool", "../other"), /unknown essential/i);
  await assert.rejects(access(active), { code: "ENOENT" });
});

test("only the selected official tool and mandatory dependencies are installed and reused", async t => {
  const { home, active, run } = await instance(t);
  await run("tool", "official-tool-sync");
  assert.deepEqual((await readdir(path.join(active, "tools"))).sort(), ["official-tool-sync", "trash"]);
  const config = path.join(active, "tools/official-tool-sync/config.js");
  await writeFile(config, "export default { local: true };");
  assert.equal((await run("tool", "official-tool-sync")).status, "installed");
  assert.equal(await readFile(config, "utf8"), "export default { local: true };");
  await assert.rejects(access(path.join(home, ".arisa")), { code: "ENOENT" });
  await assert.rejects(access(path.join(active, "skills")), { code: "ENOENT" });
});

test("the requested skill can stage tools in the active instance and preserves local edits", async t => {
  const { active, run, env } = await instance(t);
  const { file } = await run("skill", "tool-builder");
  const dir = path.join(active, "skills/tool-builder");
  assert.equal(file, path.join(dir, "SKILL.md"));
  const builder = path.join(dir, "scripts/build.mjs");
  const stage = JSON.parse((await exec(process.execPath, [builder, "stage", "demo"], { env })).stdout);
  assert.ok(stage.packageDir.startsWith(active + path.sep));
  const original = await readFile(file, "utf8");
  const baseline = path.join(active, "state/bundled-skills/tool-builder.json");
  const previous = JSON.parse(await readFile(baseline, "utf8"));
  const earlier = original + "\nEarlier release\n";
  previous["SKILL.md"] = createHash("sha256").update(earlier).digest("hex");
  await writeFile(file, earlier);
  await writeFile(baseline, JSON.stringify(previous));
  assert.equal((await run("skill", "tool-builder")).status, "updated");
  assert.equal(await readFile(file, "utf8"), original);
  await writeFile(file, "Local instructions");
  assert.equal((await run("skill", "tool-builder")).status, "customized");
  assert.equal(await readFile(file, "utf8"), "Local instructions");
  await assert.rejects(access(path.join(active, "tools")), { code: "ENOENT" });
});
