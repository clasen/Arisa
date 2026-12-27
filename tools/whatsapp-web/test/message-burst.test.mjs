import assert from "node:assert/strict";
import test from "node:test";
import { burstBypassNames, createMessageBurstCoordinator, explicitlyInvokesBypassName } from "../message-burst.js";

function harness({ failures = 0 } = {}) {
  const states = new Map();
  const enqueued = [];
  const timers = new Map();
  let clock = 1_000;
  let timerId = 0;
  const coordinator = createMessageBurstCoordinator({
    readState: async (chatId) => structuredClone(states.get(chatId) || { bursts: {} }),
    writeState: async (chatId, state) => { states.set(chatId, structuredClone(state)); },
    enqueue: async (chatId, items, metadata) => {
      if (failures-- > 0) throw new Error("Temporary IPC failure");
      enqueued.push({ chatId, items, metadata });
    },
    windowMs: 4_000,
    bypassNames: ["helper"],
    now: () => clock,
    setTimer(callback, delay) {
      const id = ++timerId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimer(id) { timers.delete(id); }
  });
  return {
    coordinator,
    enqueued,
    timers,
    advance(ms) { clock += ms; },
    async fireLatest() {
      const [id, timer] = [...timers.entries()].at(-1);
      timers.delete(id);
      await timer.callback();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
}

function message(id, body) {
  return { id, from: "group@g.us", body, receivedAt: new Date().toISOString(), type: "chat" };
}

test("retries a failed timed enqueue without waiting for another incoming message", async () => {
  const run = harness({ failures: 1 });
  await run.coordinator.add(7, message("a", "hello"));
  run.advance(4_000);
  await run.fireLatest();
  assert.equal(run.enqueued.length, 0);
  assert.equal(run.timers.size, 1);
  run.advance(2_000);
  await run.fireLatest();
  assert.equal(run.enqueued.length, 1);
  assert.equal(run.timers.size, 0);
  assert.deepEqual(run.enqueued[0].items.map((item) => item.message.id), ["a"]);
  await run.coordinator.flush(7, "7:group@g.us");
  assert.equal(run.enqueued.length, 1);
});

test("recognizes explicit configured invocations without substring false positives", () => {
  assert.deepEqual(burstBypassNames(" Helper, Arisa "), ["helper", "arisa"]);
  assert.equal(explicitlyInvokesBypassName("helper, mirá esto", ["helper"]), true);
  assert.equal(explicitlyInvokesBypassName("helpers", ["helper"]), false);
});

test("coalesces one same-chat burst and preserves chronological messages", async () => {
  const run = harness();
  await run.coordinator.add(7, message("a", "uno"));
  await run.coordinator.add(7, message("b", "dos"));
  assert.equal(run.enqueued.length, 0);
  assert.equal(run.timers.size, 1);

  run.advance(4_000);
  await run.fireLatest();
  assert.equal(run.enqueued.length, 1);
  assert.deepEqual(run.enqueued[0].items.map((item) => item.message.id), ["a", "b"]);
  assert.equal(run.enqueued[0].metadata.mode, "window");
  assert.equal(run.enqueued[0].metadata.enqueuedAt - run.enqueued[0].metadata.firstAt, 4_000);
});

test("an explicit configured invocation flushes the complete pending burst immediately", async () => {
  const run = harness();
  await run.coordinator.add(7, message("a", "te paso contexto"));
  const result = await run.coordinator.add(7, message("b", "Helper, ¿qué opinás?"));

  assert.deepEqual(result, { bypassed: true, count: 2 });
  assert.equal(run.timers.size, 0);
  assert.deepEqual(run.enqueued[0].items.map((item) => item.message.id), ["a", "b"]);
  assert.equal(run.enqueued[0].metadata.mode, "bypass");
  assert.equal(run.enqueued[0].metadata.enqueuedAt - run.enqueued[0].metadata.bypassAt, 0);
});
