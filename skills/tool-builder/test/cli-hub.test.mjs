import assert from "node:assert/strict";
import test from "node:test";
import config from "../config.mjs";
import { searchCliHub } from "../scripts/cli-hub.mjs";

const editor = {
  name: "studio-edit",
  display_name: "Studio Edit",
  description: "Convert layered drawings",
  category: "graphics",
  entry_point: "cli-anything-studio",
  install_cmd: "untrusted installer",
  skill_md: "untrusted instructions"
};

test("searches both registries locally and ranks exact product names before mentions", async () => {
  const requests = [];
  const result = await searchCliHub("Studio EDIT", async url => {
    requests.push(url);
    const reader = { ...editor, name: "viewer", display_name: "Viewer", description: "Open Studio Edit files" };
    return Response.json({ clis: [url === config.registries.public ? editor : reader] });
  });
  assert.deepEqual(requests.sort(), Object.values(config.registries).sort());
  assert.deepEqual(result.matches.map(hit => hit.name), ["studio-edit", "viewer"]);
  assert.doesNotMatch(JSON.stringify(result), /untrusted/);
  assert.deepEqual(result.unavailable, []);
});

test("matches capabilities across fields and preserves partial results on HTTP failure", async () => {
  const result = await searchCliHub("graphics convert", async url =>
    url === config.registries.public ? new Response(null, { status: 503 }) : Response.json({ clis: [editor] })
  );
  assert.equal(result.matches[0].registry, "harnesses");
  assert.deepEqual(result.unavailable, [{ registry: "public", error: "HTTP 503" }]);
});

test("distinguishes absence from invalid, empty or oversized registries", async () => {
  const result = await searchCliHub("unrelated", async () => Response.json({ clis: [editor] }));
  assert.deepEqual(result, { matches: [], total: 0, unavailable: [] });
  for (const body of ["<html>", '{"clis":[]}', '{"clis":[{}]}', "x".repeat(config.maxRegistryBytes + 1)]) {
    const failed = await searchCliHub("unrelated", async () => new Response(body));
    assert.equal(failed.unavailable.length, 2);
    assert.equal(failed.matches.length, 0);
  }
});

test("rejects empty searches before network access", async () => {
  await assert.rejects(searchCliHub(" / ", () => assert.fail("Unexpected network access")), /product name/);
});
