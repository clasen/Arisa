import test from 'node:test';
import assert from 'node:assert/strict';
import { findUpload, registerDownload, waitForCreations } from '../magnific-api.js';
import { generationArguments } from '../generation-request.js';

function mock(tool, payload, structuredContent = {}) {
  return { tools: { async run({ args }) {
    assert.equal(args.tool, tool);
    assert.deepEqual(args.arguments, payload);
    return { ok: true, output: { json: { structuredContent } } };
  } } };
}

test('upload proxy and legacy targets', () => {
  assert.equal(findUpload({ proxyUploadUrl: 'proxy', path: 'file' }).url, 'proxy');
  assert.equal(findUpload({ uploads: [{ url: 'legacy', path: 'file' }] }).url, 'legacy');
});

test('wait sends creationIdentifiers for snapshots and long polls', async () => {
  for (const timeoutSeconds of [0, 25]) {
    const client = mock('creations_wait', { creationIdentifiers: ['a'], timeoutSeconds });
    await waitForCreations(client, 'magnific', ['a'], timeoutSeconds);
  }
});

test('registration selects matching original and blocks refused previews', async () => {
  const register = data => registerDownload(mock('creations_register_download', { creationIdentifiers: ['a'], tool: 'images_generate' }, data), 'magnific', 'a', 'images_generate', 'fallback');
  assert.equal(await register({ originals: [{ identifier: 'b', url: 'other' }, { identifier: 'a', url: 'full' }] }), 'full');
  assert.equal(await register({ originals: [] }), 'fallback');
  await assert.rejects(register({ refused: [{ identifier: 'a' }] }), /refused/);
});

test('generation respects schema bounds and nests model settings', () => {
  const args = generationArguments({ prompt: 'test', aspectRatio: '9:21', seed: 0, quality: 'high' });
  assert.equal(args.seed, 0);
  assert.equal(args.quality, undefined);
  assert.deepEqual(args.extraSettings, { quality: 'high' });
  assert.throws(() => generationArguments({ prompt: 'test', count: 0 }), /count/);
  assert.throws(() => generationArguments({ prompt: 'test', seed: 2147483648 }), /seed/);
});
