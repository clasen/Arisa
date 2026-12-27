import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAccount, selectBookmarksTab } from '../account-guard.js';

test('own profile and switcher jointly verify expected account', () => {
  assert.equal(validateAccount({ profileHandle: 'Example', switcherHandles: ['example'] }, '@example').handle, 'example');
});

test('wrong account fails closed', () => {
  assert.throws(() => validateAccount({ profileHandle: 'other', switcherHandles: ['other'] }, 'example'), /mismatch/);
});

test('public profile or incomplete identity is not proof', () => {
  assert.throws(() => validateAccount({ profileHandle: 'example', switcherHandles: [] }, 'example'), /could not be verified/);
  assert.throws(() => validateAccount({ profileHandle: '', switcherHandles: ['example'] }, 'example'), /could not be verified/);
});

test('unexpected redirects cannot be exported as bookmarks', async () => {
  await assert.rejects(selectBookmarksTab({ url: () => 'https://x.com/home' }), /redirect/);
  await assert.rejects(selectBookmarksTab({ url: () => 'https://example.org/i/bookmarks' }), /origin/);
  await selectBookmarksTab({ url: () => 'https://x.com/i/bookmarks' });
});

test('history requires verified Bookmarks selection', async () => {
  await assert.rejects(selectBookmarksTab({ url: () => 'https://x.com/i/history', getByRole: () => ({ count: async () => 0 }) }), /unambiguous/);
});
