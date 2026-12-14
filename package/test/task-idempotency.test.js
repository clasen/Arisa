import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const homeDir = await mkdtemp(path.join(os.tmpdir(), "arisa-task-idempotency-home-"));
process.env.HOME = homeDir;
process.env.USERPROFILE = homeDir;

const { TaskStore } = await import("../src/core/tasks/task-store.js");
const { createTaskRunner } = await import("../src/core/tasks/task-runner.js");
const { arisaHomeDir } = await import("../src/runtime/paths.js");

test("two concurrent dispatchers execute one task id exactly once", async () => {
  await rm(arisaHomeDir, { recursive: true, force: true });
  const seedStore = new TaskStore();
  await seedStore.add({
    id: "single-execution",
    kind: "agent_task",
    runAt: new Date(Date.now() - 1_000).toISOString()
  });

  const executions = [];
  const dispatch = async (task) => {
    executions.push(task.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const first = createTaskRunner({ taskStore: new TaskStore(), dispatch });
  const second = createTaskRunner({ taskStore: new TaskStore(), dispatch });

  const results = (await Promise.all([
    first.dispatchDueTasks(),
    second.dispatchDueTasks()
  ])).flat();

  assert.deepEqual(executions, ["single-execution"]);
  assert.deepEqual(results, [{ taskId: "single-execution", status: "completed" }]);
  assert.equal((await new TaskStore().get("single-execution")).status, "done");
});

test("a cancelled task waiting in a busy lane never reaches dispatch", async () => {
  const store = new TaskStore();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const executions = [];
  const runner = createTaskRunner({
    taskStore: store,
    laneKey: () => "shared",
    dispatch: async ({ id }) => {
      executions.push(id);
      started.resolve();
      await release.promise;
    }
  });
  await store.addMany(["first", "second"].map((id, i) => ({
    id, kind: "agent_task", runAt: new Date(i).toISOString()
  })));
  const batch = runner.dispatchDueTasks();
  await started.promise;
  const cancelled = await store.cancel("second");
  release.resolve();
  const results = await batch;
  assert.equal(cancelled.status, "running");
  assert.equal(cancelled.executionStartedAt, undefined);
  assert.deepEqual(executions, ["first"]);
  assert.equal(results[1].status, "missing");
});

test("a failed completion write never replays a successful dispatch", async () => {
  const store = new TaskStore();
  await store.add({ id: "once", kind: "agent_task" });
  store.read((db) => db.exec(`CREATE TRIGGER fail_completion BEFORE UPDATE ON tasks
    WHEN NEW.id = 'once' AND NEW.status = 'done'
    BEGIN SELECT RAISE(ABORT, 'completion write failed'); END`));
  let executions = 0;
  const runner = createTaskRunner({ taskStore: store, dispatch: async () => { executions++; } });
  const [result] = await runner.dispatchDueTasks();
  assert.equal(result.status, "outcome_uncertain");
  assert.equal((await store.get("once")).status, "outcome_uncertain");
  await store.recoverInterrupted();
  assert.deepEqual(await runner.dispatchDueTasks(), []);
  assert.equal(executions, 1);
});
