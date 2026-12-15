import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Bun shares imported paths across test files. Set the home before any Arisa import.
export const homeDir = mkdtempSync(path.join(os.tmpdir(), "arisa-test-"));
export const testHome = path.join(homeDir, ".arisa");
process.env.HOME = homeDir;
process.env.USERPROFILE = homeDir;
process.env.ARISA_HOME = testHome;
process.once("exit", () => rmSync(homeDir, { recursive: true, force: true }));

const { arisaHomeDir } = await import("../src/platform/paths.js");
assert.equal(arisaHomeDir, testHome, "Arisa paths were loaded before the test home");

export async function resetHome() {
  await rm(testHome, { recursive: true, force: true });
}
