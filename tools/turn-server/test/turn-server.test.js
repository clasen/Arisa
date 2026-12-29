import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const arisaHome = await mkdtemp(path.join(os.tmpdir(), "arisa-turn-"));
process.env.ARISA_HOME = arisaHome;
const { ensureSecret, paths, stopCoturn } = await import("../index.js");
await mkdir(paths.root, { recursive: true });
after(() => rm(arisaHome, { recursive: true, force: true }));

const policy = { healthTimeoutMs: 5_000, stopTimeoutMs: 5_000, queuePollIntervalMs: 50 };

async function recordedProcess(t, ...args) {
  const child = spawn(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)", "--", ...args]);
  t.after(() => child.kill("SIGKILL"));
  await once(child.stdout, "data");
  await writeFile(paths.coturnPidFile, JSON.stringify({ pid: child.pid }));
  return child;
}

test("stops the coturn process it started", async (t) => {
  const child = await recordedProcess(t, "-c", paths.configFile);
  const exited = once(child, "exit");
  await stopCoturn(policy);
  assert.equal((await exited)[1], "SIGTERM");
});

test("leaves an unrelated process that reused the PID alone", async (t) => {
  const child = await recordedProcess(t);
  await stopCoturn(policy);
  assert.equal(child.exitCode, null);
  assert.equal(child.signalCode, null);
  await assert.rejects(readFile(paths.coturnPidFile), { code: "ENOENT" });
});

test("shares a configured secret through the managed secret file", async () => {
  assert.equal(await ensureSecret({ secret: "configured" }), "configured");
  assert.equal(await readFile(paths.secretFile, "utf8"), "configured\n");
  assert.equal(await ensureSecret({ secret: "" }), "configured");
});
