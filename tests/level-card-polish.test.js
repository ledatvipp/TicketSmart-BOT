import test from 'node:test';
import assert from 'node:assert/strict';
import { createCachedAvatarLoader, createRankCardRenderer, rankCardSvg, renderCardWorker,
  validateAvatarPng, validateAvatarUrl } from '../src/bot/utils/rank-card.js';

const profile = { level: 75, experience: 42, experienceForNextLevel: 2000, totalExperience: 123456 };
const avatarUrl = 'https://cdn.discordapp.com/avatars/300000000000000001/abc123.png';

test('all avatar cache waiters receive null on async or synchronous failure and can retry', async () => {
  for (const failure of [() => { throw new Error('offline'); }, () => Promise.reject(new Error('offline'))]) {
    let calls = 0;
    const load = createCachedAvatarLoader({ loadAvatar: () => { calls++; return failure(); } });
    assert.deepEqual(await Promise.all([load(avatarUrl), load(avatarUrl), load(avatarUrl)]), [null, null, null]);
    assert.equal(calls, 1);
    assert.equal(await load(avatarUrl), null);
    assert.equal(calls, 2, 'A failed avatar is not cached as successful data');
  }
});

test('renderer capacity remains occupied until rendering finishes and overflow falls back', async () => {
  let finish;
  let count = 0;
  const renderer = createRankCardRenderer({ maxConcurrent: 1, loadAvatar: async () => null,
    render: () => { count++; return new Promise((resolve) => { finish = resolve; }); } });
  const first = renderer({ username: 'first', profile });
  const duplicate = renderer({ username: 'first', profile });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await renderer({ username: 'overflow', profile }), null);
  assert.equal(count, 1);
  finish(Buffer.from('rendered'));
  assert.equal((await first).toString(), 'rendered');
  assert.equal(await duplicate, await first);
});

test('cards escape names, fit wide text and do not invent rewards for a zero-grant event', () => {
  const options = { username: 'W'.repeat(48) + '<script>', guildName: 'W'.repeat(48), profile,
    levelUpMeta: { previousLevel: 74, rewardSpins: 0, experienceGained: 10 } };
  const rank = rankCardSvg(options);
  assert.ok(rank.includes('HỒ SƠ CỘNG ĐỒNG'));
  assert.ok(rank.includes('…'));
  assert.equal(rank.includes('<script>'), false);
  const level = rankCardSvg({ ...options, levelUp: true });
  assert.ok(level.includes('DANH HIỆU'));
  assert.ok(level.includes('Huyền Thoại'));
  assert.equal(/MILESTONE|Minecraft reward queue|lượt quay/.test(level), false);
  const rewarded = rankCardSvg({ ...options, levelUp: true, levelUpMeta: { previousLevel: 74, rewardSpins: 2 } });
  assert.ok(rewarded.includes('+2 lượt quay'));
  for (const url of ['http://cdn.discordapp.com/embed/avatars/0.png', 'https://evil.test/a.png',
    'https://cdn.discordapp.com@evil.test/a.png', 'https://cdn.discordapp.com/avatars/300000000000000001/a.svg']) {
    assert.equal(validateAvatarUrl(url), null);
  }
  assert.equal(validateAvatarPng(Buffer.from('<svg/>')), false);
});

test('real worker renders the localized card as a bounded PNG', { timeout: 20000 }, async () => {
  const png = await renderCardWorker(rankCardSvg({ username: 'Thành viên Việt', guildName: 'IS7MC', profile }), { timeoutMs: 15000 });
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 1000);
  assert.equal(png.readUInt32BE(20), 360);
  assert.ok(png.length < 1024 * 1024);
});
