import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { revokeAsset } from '../asset-revoke.js';

test('revocation checks confirmation and hash, then preserves the exact asset privately', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'asset-revoke-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { wwwPath: path.join(root, 'www') };
  const backups = path.join(root, 'backups');
  const domain = 'example.org';
  const fileName = 'receipt.json';
  const file = path.join(config.wwwPath, domain, 'assets', fileName);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, 'content');
  const expectedHash = createHash('sha256').update('content').digest('hex');
  const revoke = args => revokeAsset({ chatId: 'test', args: { fileName, expectedHash, ...args } }, config, domain, backups);
  await assert.rejects(revoke({}), /confirm/);
  await assert.rejects(revoke({ confirm: 'true', expectedHash: '0'.repeat(64) }), /changed/);
  const result = await revoke({ confirm: 'true' });
  assert.equal(await readFile(path.join(backups, result.backupId, 'content'), 'utf8'), 'content');
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});
