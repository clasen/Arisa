import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { startDeviceAuthorization, pollDeviceAuthorization } from "../oauth-device.js";

const endpoint = new URL("https://example.org/mcp");
const cached = { client: { clientId: "old" } };

function server(reject = () => false) {
  const devices = [], polls = [], registrations = [];
  async function fetch(url, { body }) {
    const path = new URL(url).pathname;
    if (path === '/.well-known/oauth-protected-resource') return Response.json({ authorization_servers: [endpoint.origin] });
    if (path === '/.well-known/openid-configuration') return Response.json({
      registration_endpoint: endpoint.origin + '/register', device_authorization_endpoint: endpoint.origin + '/device', token_endpoint: endpoint.origin + '/token'
    });
    if (path === '/register') {
      registrations.push(body);
      return Response.json({ client_id: 'replacement' });
    }
    if (path === '/device') {
      devices.push(body);
      const error = reject(body.get('client_id'));
      if (error) return Response.json({ error, error_description: 'private diagnostic' }, { status: 401 });
      return Response.json({ device_code: 'device', user_code: 'user' });
    }
    assert.equal(path, '/token');
    polls.push(body);
    return Response.json({ access_token: 'issued' });
  }
  return { fetch, devices, polls, registrations };
}

test('S256 binds polling to a fresh verifier without exposing it at startup', async () => {
  const s = server();
  const first = await startDeviceAuthorization(s.fetch, endpoint);
  const next = await startDeviceAuthorization(s.fetch, endpoint, first.credentials);
  const { verifier } = first.credentials.pending;
  assert.match(verifier, /^[a-zA-Z0-9_-]{43,128}$/);
  assert.notEqual(next.credentials.pending.verifier, verifier);
  assert.equal(s.devices[0].get('code_challenge_method'), 'S256');
  assert.equal(s.devices[0].get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'));
  assert.ok(!s.devices[0].has('code_verifier') && !JSON.stringify(first.public).includes(verifier));
  const done = await pollDeviceAuthorization(s.fetch, first.credentials);
  assert.equal(s.polls[0].get('code_verifier'), verifier);
  assert.equal(done.credentials.pending, null);
  delete next.credentials.pending.verifier;
  await pollDeviceAuthorization(s.fetch, next.credentials);
  assert.equal(s.polls[1].has('code_verifier'), false);
});

test('invalid_client replaces a stale registration once and uses it for polling', async () => {
  const s = server(id => id === 'old' && 'invalid_client');
  const { credentials } = await startDeviceAuthorization(s.fetch, endpoint, cached);
  assert.deepEqual(s.devices.map(form => form.get('client_id')), ['old', 'replacement']);
  await pollDeviceAuthorization(s.fetch, credentials);
  assert.equal(s.polls[0].get('client_id'), 'replacement');
  assert.equal(s.registrations.length, 1);
  assert.equal(cached.client.clientId, 'old');
});

test('forced registration skips stale client but never replaces a token-bound registration', async () => {
  const s = server();
  for (const tokens of [null, { accessToken: 'active' }, { refreshToken: 'renewable' }]) {
    await startDeviceAuthorization(s.fetch, endpoint, { ...cached, tokens }, { refreshClient: true });
  }
  assert.deepEqual(s.devices.map(form => form.get('client_id')), ['replacement', 'old', 'old']);
  assert.equal(s.registrations.length, 1);
});

test('registration retries are bounded and errors exclude untrusted diagnostics', async () => {
  for (const [error, credentials, retries] of [['invalid_client', cached, 1], ['invalid_client', { ...cached, tokens: { accessToken: 'active' } }, 0], ['invalid_scope', cached, 0], ['private diagnostic', cached, 0]]) {
    const s = server(() => error);
    await assert.rejects(startDeviceAuthorization(s.fetch, endpoint, credentials), {
      message: 'OAuth device authorization failed with HTTP 401' + (error.startsWith('invalid_') ? ': ' + error : '')
    });
    assert.equal(s.registrations.length, retries);
    assert.equal(s.devices.length, 1 + retries);
  }
});
