import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cardProgress,
  createCachedAvatarLoader,
  levelUpCardSvg,
  normalizeLevelUpMeta,
  rankCardSvg,
  validateAvatarUrl,
} from '../src/bot/utils/rank-card.js';
import { chatLevelAheadWhere, chatLevelRankOrderBy } from '../src/services/chatLevelRankPolicy.js';

test('level-up metadata preserves multi-level jumps and rewards', () => {
  const profile = { level: 14, experience: 25, totalExperience: 5000, experienceForNextLevel: 425 };
  assert.deepEqual(normalizeLevelUpMeta(profile, {
    previousLevel: 11,
    levelsGained: 3,
    experienceGained: 900,
    rewardSpins: 5,
  }), {
    previousLevel: 11,
    newLevel: 14,
    levelsGained: 3,
    experienceGained: 900,
    rewardSpins: 5,
  });
});

test('level-up card is visually distinct and escapes untrusted text', () => {
  const svg = levelUpCardSvg({
    username: '<script>alert(1)</script>',
    guildName: 'IS7MC & Friends',
    profile: { level: 12, experience: 245, totalExperience: 3095, experienceForNextLevel: 400 },
    levelUpMeta: { previousLevel: 11, levelsGained: 1, experienceGained: 20, rewardSpins: 1 },
  });
  assert.match(svg, /width="1000" height="420"/);
  assert.match(svg, /LEVEL UP!/);
  assert.match(svg, /\+20 XP/);
  assert.match(svg, /\+1 SPIN/);
  assert.match(svg, /IS7MC &amp; Friends/);
  assert.doesNotMatch(svg, /<script>/i);
});

test('rank card keeps the compact profile layout', () => {
  const svg = rankCardSvg({
    username: 'Player', guildName: 'IS7MC', position: 24,
    profile: { level: 12, experience: 245, totalExperience: 3095, experienceForNextLevel: 400 },
  });
  assert.match(svg, /width="1000" height="360"/);
  assert.match(svg, /PLAYER STATS/);
  assert.match(svg, /#24/);
  assert.doesNotMatch(svg, /REWARD UNLOCKED/);
});

test('rankCardSvg delegates to dedicated level-up layout', () => {
  const svg = rankCardSvg({
    username: 'Player', guildName: 'IS7MC', levelUp: true,
    profile: { level: 2, experience: 10, totalExperience: 235, experienceForNextLevel: 150 },
    levelUpMeta: { previousLevel: 1, experienceGained: 20, rewardSpins: 2 },
  });
  assert.match(svg, /height="420"/);
  assert.match(svg, /LEVEL CŨ/);
  assert.match(svg, /\+2 SPIN/);
});

test('card progress clamps malformed profile values safely', () => {
  assert.deepEqual(cardProgress({ level: -1, experience: 999, totalExperience: -1, experienceForNextLevel: 10 }), {
    level: 0, needed: 10, experience: 10, total: 0, ratio: 1,
  });
});

test('avatar fetch boundary only accepts canonical Discord CDN PNG URLs', () => {
  assert.equal(validateAvatarUrl('https://cdn.discordapp.com/avatars/123456789012345678/abcdef.png?size=1024'), 'https://cdn.discordapp.com/avatars/123456789012345678/abcdef.png?size=256');
  assert.equal(validateAvatarUrl('https://evil.example/avatars/123456789012345678/abcdef.png'), null);
  assert.equal(validateAvatarUrl('https://cdn.discordapp.com/avatars/123456789012345678/abcdef.webp'), null);
});

test('exact rank policy uses the same deterministic tie-break order as leaderboard', () => {
  const updatedAt = new Date('2026-09-02T00:00:00.000Z');
  const profile = { id: 'p-20', level: 12, totalExperience: 3095, updatedAt };
  assert.deepEqual(chatLevelRankOrderBy(), [
    { level: 'desc' }, { totalExperience: 'desc' }, { updatedAt: 'asc' }, { id: 'asc' },
  ]);
  assert.deepEqual(chatLevelAheadWhere('guild-1', profile), {
    guildId: 'guild-1',
    OR: [
      { level: { gt: 12 } },
      { level: 12, totalExperience: { gt: 3095 } },
      { level: 12, totalExperience: 3095, updatedAt: { lt: updatedAt } },
      { level: 12, totalExperience: 3095, updatedAt, id: { lt: 'p-20' } },
    ],
  });
});


test('avatar cache deduplicates burst CDN fetches', async () => {
  const png = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0);
  png.writeUInt32BE(13, 8);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(64, 16);
  png.writeUInt32BE(64, 20);
  let calls = 0;
  const load = createCachedAvatarLoader({
    loadAvatar: async () => { calls += 1; await new Promise((resolve) => setTimeout(resolve, 5)); return png; },
    ttlMs: 60_000,
    maxEntries: 4,
  });
  const url = 'https://cdn.discordapp.com/avatars/123456789012345678/abcdef.png';
  const [first, second, third] = await Promise.all([load(url), load(url), load(url)]);
  assert.equal(calls, 1);
  assert.equal(first, png);
  assert.equal(second, png);
  assert.equal(third, png);
  await load(url);
  assert.equal(calls, 1);
});
