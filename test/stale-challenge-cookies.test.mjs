import test from 'node:test';
import assert from 'node:assert/strict';
import { clearStaleChallengeCookies, staleChallengeCookie } from '../backend/browser.mjs';

function fakeContext(cookies) {
  const removed = [];
  return {
    removed,
    async cookies() { return cookies.filter(c => !removed.some(r => r.name === c.name && r.domain === c.domain && r.path === c.path)); },
    async clearCookies(filter) { removed.push(filter); },
  };
}

test('only Cloudflare challenge state matches the stale pattern', () => {
  for (const name of ['cf_clearance', '__cf_bm', 'cf_chl_rc_ni', 'cf_chl_rc_i', 'cf_chl_rc_m', 'cf_chl_2', 'cf_chl_prog', '_cfuvid', '__cfruid']) {
    assert.equal(staleChallengeCookie.test(name), true, `${name} must be cleared`);
  }
  for (const name of ['__Secure-next-auth.session-token.0', '__Secure-next-auth.csrf-token', 'oai-did', '_account', 'cf_clearance_v2']) {
    assert.equal(staleChallengeCookie.test(name), false, `${name} must survive`);
  }
});

test('clears challenge state on chatgpt/openai hosts and keeps the signed-in session', async () => {
  const context = fakeContext([
    { name: 'cf_clearance', domain: '.chatgpt.com', path: '/' },
    { name: '__cf_bm', domain: '.chatgpt.com', path: '/' },
    { name: 'cf_chl_rc_ni', domain: 'chatgpt.com', path: '/' },
    { name: '_cfuvid', domain: '.openai.com', path: '/' },
    { name: 'cf_clearance', domain: '.auth.openai.com', path: '/' },
    { name: '__Secure-next-auth.session-token.0', domain: '.chatgpt.com', path: '/' },
    { name: '__Secure-next-auth.session-token.1', domain: '.chatgpt.com', path: '/' },
    { name: 'oai-did', domain: '.chatgpt.com', path: '/' },
  ]);
  const dropped = await clearStaleChallengeCookies(context, 'https://chatgpt.com');
  assert.deepEqual(dropped.sort(), ['__cf_bm', '_cfuvid', 'cf_chl_rc_ni', 'cf_clearance', 'cf_clearance']);
  const survivors = (await context.cookies()).map(c => c.name).sort();
  assert.deepEqual(survivors, ['__Secure-next-auth.session-token.0', '__Secure-next-auth.session-token.1', 'oai-did']);
});

test('leaves unrelated hosts alone', async () => {
  const context = fakeContext([
    { name: 'cf_clearance', domain: '.example.com', path: '/' },
    { name: '__cf_bm', domain: '.github.com', path: '/' },
  ]);
  const dropped = await clearStaleChallengeCookies(context, 'https://chatgpt.com');
  assert.deepEqual(dropped, []);
  assert.equal((await context.cookies()).length, 2);
});

test('cookie failures never break a turn', async () => {
  const context = {
    async cookies() { throw new Error('storage unavailable'); },
    async clearCookies() { throw new Error('unreachable'); },
  };
  assert.deepEqual(await clearStaleChallengeCookies(context, 'https://chatgpt.com'), []);
});
