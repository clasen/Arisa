import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const method = source.slice(source.indexOf('  async ensureClient(chatId) {'), source.indexOf('  async createClient(chatId) {'));

test('concurrent startup callers share one client creation and failures permit retry', async () => {
  const Manager = vm.runInNewContext(`(class { ${method} })`, { normalizeChatId: String });
  const manager = new Manager();
  manager.pendingClients = new Map();
  let release;
  let calls = 0;
  manager.createClient = () => { calls++; return new Promise(resolve => { release = resolve; }); };
  const first = manager.ensureClient(7);
  const second = manager.ensureClient('7');
  assert.equal(calls, 1);
  const client = {};
  release(client);
  assert.equal(await first, client);
  assert.equal(await second, client);
  assert.equal(manager.pendingClients.size, 0);
  manager.createClient = async () => { throw new Error('startup failure'); };
  await assert.rejects(manager.ensureClient(7), /startup failure/);
  assert.equal(manager.pendingClients.size, 0);
  manager.createClient = async () => client;
  assert.equal(await manager.ensureClient(7), client);
});
