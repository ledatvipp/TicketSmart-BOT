// Kiểm thử nâng cấp Level Chat: tối ưu hot path, dọn sổ cái, card mới và cache render.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const guildId = '300000000000000001';
const userId = '300000000000000002';
const channelId = '300000000000000003';

let tempDir;
let db;
let service;
let card;
let tiers;

async function replayMigrations(dbPath) {
  const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationsDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  const { DatabaseSync } = await import('node:sqlite');
  const connection = new DatabaseSync(dbPath);
  try {
    connection.exec('PRAGMA foreign_keys=ON');
    for (const entry of entries) connection.exec(await readFile(new URL(`${entry.name}/migration.sql`, migrationsDir), 'utf8'));
  } finally {
    connection.close();
  }
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'chat-level-upgrade-'));
  const databasePath = join(tempDir, 'chat-level.db');
  await replayMigrations(databasePath);
  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.NODE_ENV = 'test';
  ({ prisma: db } = await import('../src/lib/db.js'));
  await db.$connect();
  service = await import('../src/services/chatLevelService.js');
  card = await import('../src/bot/utils/rank-card.js');
  tiers = await import('../src/services/chatLevelTiers.js');
});

after(async () => {
  await db?.$disconnect();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

// ── Config & hot path ────────────────────────────────────────────────────────
test('normalizeChatLevelConfig memo hóa theo nội dung và trả về object đóng băng', () => {
  const input = { enabled: true, allowedChannelIds: [channelId], xpPerMessage: 33 };
  const first = service.normalizeChatLevelConfig(input);
  const second = service.normalizeChatLevelConfig({ ...input });
  assert.equal(first, second, 'cùng nội dung phải dùng chung kết quả đã chuẩn hóa');
  assert.equal(first.xpPerMessage, 33);
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first.allowedChannelIds) && Object.isFrozen(first.chatGames));
  assert.equal(service.normalizeChatLevelConfig(JSON.stringify(input)).xpPerMessage, 33);
  assert.notEqual(service.normalizeChatLevelConfig({ ...input, xpPerMessage: 34 }), first);
});

test('normalizeChatLevelConfig không đóng băng object đầu vào và không cache config lỗi', () => {
  const input = { enabled: true, extensionBlock: { nested: ['a'] } };
  service.normalizeChatLevelConfig(input);
  assert.equal(Object.isFrozen(input), false);
  assert.equal(Object.isFrozen(input.extensionBlock), false);

  const invalid = { accentColor: 'not-a-color' };
  assert.throws(() => service.normalizeChatLevelConfig(invalid), /Màu Level Chat/);
  assert.throws(() => service.normalizeChatLevelConfig(invalid), /Màu Level Chat/);
  assert.throws(() => service.normalizeChatLevelConfig({ password: 'x' }), /không được chứa/);
});

test('prepared runtime config bypasses repeated serialization while mutable inputs stay validated', () => {
  const input = { enabled: true, allowedChannelIds: [channelId], xpPerMessage: 21 };
  const prepared = service.normalizeChatLevelConfig(input);
  const original = JSON.stringify;
  let serialized = 0;
  try {
    JSON.stringify = (...args) => { serialized += 1; return original(...args); };
    for (let count = 0; count < 1000; count++) assert.equal(service.normalizeChatLevelConfig(prepared), prepared);
    assert.equal(serialized, 0);
    input.xpPerMessage = 22;
    assert.equal(service.normalizeChatLevelConfig(input).xpPerMessage, 22);
    assert.ok(serialized > 0);
  } finally { JSON.stringify = original; }
});

test('non-finite raw config cannot collide with a cached JSON-null default', () => {
  for (const [index, value] of [Infinity, -Infinity, NaN].entries()) {
    service.normalizeChatLevelConfig({ xpPerMessage: null, minContentLength: 12 + index });
    assert.throws(() => service.normalizeChatLevelConfig({ xpPerMessage: value, minContentLength: 12 + index }));
  }
});

test('từ giảm XP vẫn khớp đúng sau khi cache regex (có dấu, ký tự chen giữa, có link)', () => {
  const config = service.normalizeChatLevelConfig({ profanityTerms: ['vcl', 'đm'], xpPerMessage: 20, profanityXpMultiplier: 0.5 });
  const clean = service.experienceForChatMessage(config, 'Mình đang build farm sắt trong survival');
  assert.equal(clean.moderated, false);
  assert.equal(clean.experienceGained, 20 + 5 * 0 + clean.streakBonus);
  for (const content of ['vcl', 'v.c.l quá', 'ĐM nó', 'đ m', 'ôi vcl!']) {
    const result = service.experienceForChatMessage(config, content);
    assert.equal(result.moderated, true, content);
    assert.equal(result.experienceGained, 10, content);
  }
  assert.equal(service.experienceForChatMessage(config, 'https://example.com/vcl nhưng nội dung bình thường').moderated, false);
  assert.equal(service.experienceForChatMessage(config, 'abcvclxyz').moderated, false);
  const noTerms = service.normalizeChatLevelConfig({ profanityTerms: [] });
  assert.equal(service.experienceForChatMessage(noTerms, 'vcl').moderated, false);
});

test('RANK_TIERS/getRankTier được re-export từ service và khớp module tiers', () => {
  assert.equal(service.RANK_TIERS, tiers.RANK_TIERS);
  assert.equal(service.getRankTier(50).key, 'diamond');
  assert.equal(tiers.getRankTier(-5).key, 'bronze');
  assert.equal(tiers.getRankTier('x').key, 'bronze');
});

// ── Sổ cái ───────────────────────────────────────────────────────────────────
test('luồng award vẫn đúng và pruneChatLevelLedger chỉ xóa dòng quá hạn', async () => {
  const config = service.normalizeChatLevelConfig({
    enabled: true, requiredVerifiedRoleIds: [], allowedChannelIds: [channelId], minContentLength: 3, cooldownSeconds: 60, announcementEnabled: false,
  });
  const base = new Date('2026-01-01T00:00:00Z');
  const award = (messageId, now, content) => service.awardChatMessage({
    guildId, userId, messageId, channelId, content, memberRoleIds: [], config, now, db,
  });
  const first = await award('300000000000000101', base, 'Mình đang tìm cách build farm sắt trong survival');
  assert.equal(first.awarded, true, JSON.stringify(first));
  const cooled = await award('300000000000000102', new Date(base.getTime() + 5_000), 'Ai biết shop bán kim cương giá rẻ không vậy');
  assert.deepEqual([cooled.awarded, cooled.reason], [false, 'cooldown']);
  const later = await award('300000000000000103', new Date(base.getTime() + 120_000), 'Hôm nay server có sự kiện gì thú vị không nhỉ');
  assert.equal(later.awarded, true);
  assert.equal(await db.chatLevelMessage.count(), 3, 'mọi tin đủ điều kiện đều có dòng sổ cái');

  const now = new Date(base.getTime() + 40 * 86_400_000);
  // 3 dòng đều cũ hơn 30 ngày; thêm 1 dòng mới để chứng minh không bị xóa nhầm.
  await db.chatLevelMessage.create({ data: { guildId, userId, messageId: '300000000000000104', normalizedContent: 'moi', awardedExperience: 0, createdAt: new Date(now.getTime() - 86_400_000) } });
  assert.equal(await service.pruneChatLevelLedger({ retentionDays: 30, now }), 3);
  const remaining = await db.chatLevelMessage.findMany({ select: { messageId: true } });
  assert.deepEqual(remaining.map((row) => row.messageId), ['300000000000000104']);
  assert.equal(await service.pruneChatLevelLedger({ retentionDays: 30, now }), 0);
  assert.equal(await service.pruneChatLevelLedger({ retentionDays: 'abc', now }), 0, 'retention không hợp lệ rơi về mặc định 30 ngày');
});

test('pruneChatLevelLedger dọn theo lô và tôn trọng maxBatches', async () => {
  await db.chatLevelMessage.deleteMany();
  const old = new Date('2020-01-01T00:00:00Z');
  const rows = Array.from({ length: 2500 }, (_, index) => ({
    guildId, userId, messageId: `3100000000000${String(index).padStart(5, '0')}`, normalizedContent: 'cu', awardedExperience: 0, createdAt: old,
  }));
  for (let start = 0; start < rows.length; start += 500) await db.chatLevelMessage.createMany({ data: rows.slice(start, start + 500) });
  assert.equal(await service.pruneChatLevelLedger({ retentionDays: 30, maxBatches: 1 }), 1000);
  assert.equal(await service.pruneChatLevelLedger({ retentionDays: 30, maxBatches: 10 }), 1500);
  assert.equal(await db.chatLevelMessage.count({ where: { createdAt: old } }), 0);
});

// ── Card ─────────────────────────────────────────────────────────────────────
const sampleProfile = { level: 18, experience: 40, experienceForNextLevel: 525, totalExperience: 5120 };

test('rankCardSvg hiển thị bậc danh hiệu, gợi ý bậc kế tiếp và huy chương top 3', () => {
  const svg = card.rankCardSvg({ username: 'Việt', guildName: 'IS7MC', profile: sampleProfile, position: 2 });
  assert.match(svg, /^<svg /);
  assert.ok(svg.includes('VÀNG'), 'tên bậc danh hiệu');
  assert.ok(svg.includes('Còn 12 cấp nữa để đạt Bạch Kim'));
  assert.ok(svg.includes('#2'), 'thứ hạng');
  assert.ok(svg.includes('CÒN LẠI') && svg.includes('485 XP'));
  assert.ok(svg.includes('#d5dbe3'), 'huy chương bạc cho hạng 2');
  const fourth = card.rankCardSvg({ username: 'Việt', profile: sampleProfile, position: 4 });
  assert.equal(fourth.includes('#d5dbe3'), false, 'hạng 4 không có huy chương');
  const none = card.rankCardSvg({ username: 'Việt', profile: sampleProfile, position: null });
  assert.ok(none.includes('>—<'), 'chưa xếp hạng hiển thị dấu gạch');
});

test('rankCardSvg thoát ký tự nguy hiểm và bậc cao nhất không đưa gợi ý sai', () => {
  const svg = card.rankCardSvg({ username: '<script>alert("x")</script>', guildName: '"&\'', profile: { level: 80, experience: 1, experienceForNextLevel: 2000, totalExperience: 99 } });
  assert.equal(svg.includes('<script>'), false);
  assert.ok(svg.includes('&lt;script&gt;'));
  assert.ok(svg.includes('HUYỀN THOẠI'));
  assert.ok(svg.includes('Bạn đang ở bậc danh hiệu cao nhất'));
  assert.equal(card.nextTierHint(4), 'Còn 1 cấp nữa để đạt Bạc');
});

test('levelUpCardSvg báo thăng hạng khi vượt ngưỡng bậc danh hiệu', () => {
  const tierUp = card.rankCardSvg({ levelUp: true, username: 'A', profile: { level: 15, experience: 0, experienceForNextLevel: 475, totalExperience: 3000 }, levelUpMeta: { previousLevel: 14, experienceGained: 20 } });
  assert.ok(tierUp.includes('THĂNG HẠNG'));
  assert.ok(tierUp.includes('Thăng hạng Vàng!'));
  const normal = card.rankCardSvg({ levelUp: true, username: 'A', profile: { level: 8, experience: 0, experienceForNextLevel: 275, totalExperience: 900 }, levelUpMeta: { previousLevel: 7, experienceGained: 20 } });
  assert.equal(normal.includes('THĂNG HẠNG'), false);
  assert.ok(normal.includes('CỘT MỐC'));
});

// ── Renderer cache ───────────────────────────────────────────────────────────
function makeRenderer(overrides = {}) {
  const calls = { render: 0, avatar: 0 };
  let clock = 1_000;
  const renderer = card.createRankCardRenderer({
    render: async () => { calls.render += 1; await new Promise((resolve) => setImmediate(resolve)); return Buffer.from(`png-${calls.render}`); },
    loadAvatar: async () => { calls.avatar += 1; return null; },
    now: () => clock,
    ...overrides,
  });
  return { renderer, calls, tick: (ms) => { clock += ms; } };
}

test('renderer cache: cùng thông số chỉ vẽ một lần, khác thông số hoặc hết TTL thì vẽ lại', async () => {
  const { renderer, calls, tick } = makeRenderer({ cacheTtlMs: 1000 });
  const options = { username: 'A', guildName: 'G', profile: sampleProfile, position: 3, avatarUrl: 'https://cdn.discordapp.com/avatars/1/a.png' };
  const first = await renderer(options);
  const second = await renderer({ ...options });
  assert.equal(calls.render, 1);
  assert.equal(first, second);
  await renderer({ ...options, position: 4 });
  assert.equal(calls.render, 2);
  await renderer({ ...options, profile: { ...sampleProfile, experience: 41 } });
  assert.equal(calls.render, 3);
  tick(1500);
  await renderer(options);
  assert.equal(calls.render, 4, 'hết TTL phải vẽ lại');
});

test('renderer cache: gộp yêu cầu đồng thời, không cache level-up và không cache lỗi', async () => {
  const { renderer, calls } = makeRenderer();
  const options = { username: 'A', guildName: 'G', profile: sampleProfile, position: 1 };
  const [a, b, c] = await Promise.all([renderer(options), renderer(options), renderer(options)]);
  assert.equal(calls.render, 1);
  assert.ok(a === b && b === c);

  await renderer({ ...options, levelUp: true });
  await renderer({ ...options, levelUp: true });
  assert.equal(calls.render, 3, 'level-up card luôn vẽ mới');

  let fail = true;
  const flaky = card.createRankCardRenderer({ render: async () => { if (fail) throw new Error('boom'); return Buffer.from('ok'); }, loadAvatar: async () => null });
  assert.equal(await flaky(options), null);
  fail = false;
  assert.equal((await flaky(options)).toString(), 'ok', 'lỗi trước đó không bị cache');
});

test('renderer cache: giới hạn số mục (LRU) và vẫn trả null khi quá tải năng lực vẽ', async () => {
  const { renderer, calls } = makeRenderer({ cacheEntries: 2 });
  const make = (n) => ({ username: `U${n}`, guildName: 'G', profile: sampleProfile, position: n });
  await renderer(make(1)); await renderer(make(2)); await renderer(make(3));
  await renderer(make(1));
  assert.equal(calls.render, 4, 'mục cũ nhất đã bị loại khỏi cache');

  const busy = card.createRankCardRenderer({ render: () => new Promise(() => {}), loadAvatar: async () => null, maxConcurrent: 1 });
  void busy({ username: 'X', profile: sampleProfile });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await busy({ username: 'Y', profile: sampleProfile }), null);
});

// ── Dashboard: tổng quan & tra cứu thành viên ───────────────────────────────
test('getChatLevelOverview tổng hợp thành viên, hoạt động và phân bố bậc', async () => {
  const overviewGuild = '300000000000000010';
  const now = new Date('2026-06-15T12:00:00Z');
  const hoursAgo = (h) => new Date(now.getTime() - h * 3_600_000);
  const rows = [
    { userId: '300000000000000011', level: 1, totalExperience: 100, lastAwardedAt: hoursAgo(1) },
    { userId: '300000000000000012', level: 30, totalExperience: 5000, lastAwardedAt: hoursAgo(48) },
    { userId: '300000000000000013', level: 80, totalExperience: 90000, lastAwardedAt: hoursAgo(24 * 20) },
  ];
  for (const row of rows) {
    await db.chatLevelProfile.create({ data: { guildId: overviewGuild, experience: 0, ...row } });
  }

  const overview = await service.getChatLevelOverview({ guildId: overviewGuild, now });
  assert.equal(overview.members, 3);
  assert.equal(overview.totalExperience, 95100);
  assert.equal(overview.highestLevel, 80);
  assert.equal(overview.active24h, 1);
  assert.equal(overview.active7d, 2);
  assert.equal(overview.tiers.reduce((sum, tier) => sum + tier.count, 0), 3, 'mỗi thành viên thuộc đúng một bậc');

  const empty = await service.getChatLevelOverview({ guildId: '300000000000000099', now });
  assert.equal(empty.members, 0);
  assert.equal(empty.totalExperience, 0);
});

test('resolveGuildMembers: cache, negative cache, ID không hợp lệ, không token và 429', async () => {
  const members = await import('../src/lib/discordMembers.js');
  members.clearGuildMemberCache();
  const guild = '300000000000000020';
  const ok = '300000000000000021';
  const gone = '300000000000000022';
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.endsWith(`/${gone}`)) return { status: 404, ok: false };
    return { status: 200, ok: true, json: async () => ({ nick: null, user: { id: ok, username: 'tester', global_name: 'Tester', avatar: 'abc123' } }) };
  };
  let clock = 1_000_000;
  const options = { fetchImpl, now: () => clock, token: 'x' };

  const first = await members.resolveGuildMembers(guild, [ok, gone, ok, 'not-an-id'], options);
  assert.deepEqual(Object.keys(first).sort(), [gone, ok].sort(), 'ID rác bị loại, ID trùng gộp lại');
  assert.equal(first[ok].displayName, 'Tester');
  assert.equal(first[ok].avatarUrl, `https://cdn.discordapp.com/avatars/${ok}/abc123.png?size=64`);
  assert.equal(first[gone], null);
  assert.equal(urls.length, 2);

  await members.resolveGuildMembers(guild, [ok, gone], options);
  assert.equal(urls.length, 2, 'lần hai phục vụ từ cache (kể cả 404)');

  clock += 3 * 60_000; // hết TTL miss (2p) nhưng chưa hết TTL hit (10p)
  await members.resolveGuildMembers(guild, [ok, gone], options);
  assert.equal(urls.length, 3, 'chỉ tra lại thành viên 404');

  members.clearGuildMemberCache();
  const noToken = await members.resolveGuildMembers(guild, [ok], { ...options, token: '' });
  assert.equal(noToken[ok], null);
  assert.equal(urls.length, 3, 'không có token thì không gọi Discord');

  let calls = 0;
  const limited = await members.resolveGuildMembers(guild, Array.from({ length: 12 }, (_, i) => `3000000000000001${String(i).padStart(2, '0')}`), {
    ...options,
    fetchImpl: async () => { calls += 1; return { status: 429, ok: false }; },
  });
  assert.ok(calls <= 4, 'dừng ngay khi bị rate limit');
  assert.ok(Object.values(limited).every((value) => value === null));
  members.clearGuildMemberCache();
});

test('Level Chat v2: Happy Hour, VN calendar streak, Quality Bonus, thống kê tuần & Rank Card badges', async () => {
  const upgradeGuild = '300000000000000077';
  const upgradeUserA = '300000000000000078';
  const upgradeUserB = '300000000000000079';
  const upgradeChannel = '300000000000000080';

  const cfg = service.normalizeChatLevelConfig({
    enabled: true,
    requiredVerifiedRoleIds: [],
    allowedChannelIds: [upgradeChannel],
    xpPerMessage: 20,
    minContentLength: 5,
    cooldownSeconds: 0,
    happyHourEnabled: true,
    happyHourStart: 20,
    happyHourEnd: 22,
    happyHourMultiplier: 2.0,
    qualityBonusEnabled: true,
    qualityBonusXp: 5,
  });
  assert.equal(cfg.happyHourEnabled, true);
  assert.equal(cfg.happyHourMultiplier, 2);
  assert.equal(cfg.qualityBonusXp, 5);

  // 20:30 VN = 13:30 UTC
  const happyTime = new Date('2026-11-28T13:30:00Z');
  const hh = service.getHappyHourStatus(cfg, happyTime);
  assert.equal(hh.active, true);
  assert.equal(hh.minutesRemaining, 90);

  // Chat lúc 23:30 VN ngày 27/11 -> chat lại 08:30 VN ngày 28/11 vẫn giữ streak ngày (+5 EXP)
  const lateNightVn = new Date('2026-11-27T16:30:00Z');
  const nextMorningVn = new Date('2026-11-28T01:30:00Z');
  assert.equal(service.calculateDailyChatStreak(lateNightVn, nextMorningVn).streakBonus, 5);

  // Tạo chuỗi 3 ngày liên tiếp cho A (theo thứ tự thời gian từ cũ đến mới) và 1 ngày cho B để kiểm tra stats + Weekly Leaderboard
  await service.awardChatMessage({
    guildId: upgradeGuild, userId: upgradeUserA, messageId: '300000000000009003', channelId: upgradeChannel,
    content: 'Chào buổi tối cả server iS7mc nhé', memberRoleIds: [], config: cfg, now: new Date(happyTime.getTime() - 2 * 86_400_000), db,
  });
  await service.awardChatMessage({
    guildId: upgradeGuild, userId: upgradeUserA, messageId: '300000000000009002', channelId: upgradeChannel,
    content: 'Hướng dẫn thêm ở đảo Skyblock nè bạn ơi', memberRoleIds: [], config: cfg, now: new Date(happyTime.getTime() - 86_400_000), db,
  });

  // Tin nhắn chi tiết (>= 55 ký tự) hoặc reply giúp người chơi trong Giờ Vàng được cộng Quality Bonus + Streak ngày
  const replyRes = await service.awardChatMessage({
    guildId: upgradeGuild,
    userId: upgradeUserA,
    messageId: '300000000000009001',
    channelId: upgradeChannel,
    content: 'Bạn vào /warp shop để đổi mảnh nâng cấp nhé',
    memberRoleIds: [],
    isReply: true,
    config: cfg,
    now: happyTime,
    db,
  });
  assert.equal(replyRes.awarded, true);
  assert.equal(replyRes.happyHour, true);
  assert.equal(replyRes.streakBonus, 5);
  assert.equal(replyRes.qualityBonus, 5);
  assert.equal(replyRes.experienceGained, 50); // 20 * 2 (Happy Hour) + 5 (Streak) + 5 (Quality Reply)

  await service.awardChatMessage({
    guildId: upgradeGuild, userId: upgradeUserB, messageId: '300000000000009004', channelId: upgradeChannel,
    content: 'Vào boss cùng mình nào ae ơi', memberRoleIds: [], config: cfg, now: new Date('2026-11-28T05:00:00Z'), db,
  });

  const statsA = await service.getMemberActivityStats({ guildId: upgradeGuild, userId: upgradeUserA, now: happyTime, db });
  assert.equal(statsA.streakDays, 3);
  assert.equal(statsA.weeklyMessages, 3);
  assert.ok(statsA.weeklyXp >= 100);

  const weeklyTop = await service.getWeeklyChatLeaderboard(upgradeGuild, 10, happyTime, db);
  assert.equal(weeklyTop.length, 2);
  assert.equal(weeklyTop[0].userId, upgradeUserA);
  assert.ok(weeklyTop[0].weeklyExperience > weeklyTop[1].weeklyExperience);

  // Rank Card SVG hiển thị pill badges khi có stats + Happy Hour mà không làm hỏng XML/SVG
  const cardSvg = card.rankCardSvg({
    username: 'HeroPlayer',
    guildName: 'IS7MC',
    profile: { ...replyRes.profile, experienceForNextLevel: 100 },
    position: 1,
    stats: { streakDays: statsA.streakDays, weeklyXp: statsA.weeklyXp, happyHour: true, happyMultiplier: 2 },
  });
  assert.ok(cardSvg.includes('Streak 3 ngay'));
  assert.ok(cardSvg.includes('Gio Vang x2'));

  // Kiểm tra /level slash command metadata hợp lệ
  const levelCmd = await import('../src/bot/commands/level.js');
  const json = levelCmd.data.toJSON();
  const adminGroup = json.options.find((o) => o.name === 'admin');
  assert.ok(adminGroup.options.some((o) => o.name === 'channel'));
  assert.ok(adminGroup.options.some((o) => o.name === 'config'));
});
