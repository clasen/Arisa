import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { restorePage } from '../page-restore.js';

test('restores exactly one absent page and preserves unrelated routes', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'page-restore-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const domain = 'example.org', slug = 'news', backupId = randomUUID();
  const backupRoot = path.join(dir, 'backups');
  await fs.mkdir(path.join(backupRoot, backupId), { recursive: true });
  await fs.writeFile(path.join(backupRoot, backupId, 'previous.json'), JSON.stringify({ domain, slug, page: null }));
  const file = path.join(dir, domain, 'data', 'pages.json');
  await fs.mkdir(path.dirname(file), { recursive: true });
  const home = { slug: 'home', html: 'unchanged' };
  await fs.writeFile(file, JSON.stringify([home, { slug, html: 'new page' }]));
  let deleted;
  const expectedHtmlHash = createHash('sha256').update('new page').digest('hex');
  const args = { domain, slug, backupId, expectedHtmlHash, confirm: 'true' };
  const context = { args, chatId: 'test', config: { wwwPath: dir }, backupRoot, db: { del: async (...keys) => { deleted = keys; } } };
  await assert.rejects(restorePage({ ...context, args: { ...args, expectedHtmlHash: '0'.repeat(64) } }), /Live page changed/);
  const result = await restorePage(context);
  assert.equal(result.removed, true);
  assert.deepEqual(JSON.parse(await fs.readFile(file)), [home]);
  assert.deepEqual(deleted, ['pages', 'example.org::news']);
});
