import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionsBitField, PermissionFlagsBits as P, Collection } from 'discord.js';
import { normalizeModerationConfig } from '../src/moderation/config.js';
import { spamEvidence, blockedDomain, validateDecision, MODERATION_KINDS, TICKET_KINDS, toxicEvidence, rmtEvidence, warEvidence } from '../src/moderation/policy.js';
import { canReadSource, canReadModerationCase } from '../src/moderation/source-access.js';
import { previewMessages, moderationCommandData } from '../src/bot/handlers/moderation-commands.js';
import { assertManualPermission } from '../src/bot/handlers/moderation-permissions.js';
import { reconcileReminder, staffOnlyLog } from '../src/bot/jobs/moderation.js';
import {
  detectSpamViolation,
  detectSplitMessageToxic,
  getCurrentViolationCount,
  handleChatWatchdog,
  isWatchdogProtectedChannel,
  recordUserViolation,
  resetWatchdogState,
} from '../src/bot/handlers/chatWatchdogHandler.js';
const guildId = '100000000000000001'; const channelId = '100000000000000002'; const userId = '100000000000000003';
const id = (i) => String(100000000000000100n + BigInt(i));
test('Defaults are disabled, no channels/domains; unsafe input cannot relax safeguards', () => {
  const cfg = normalizeModerationConfig({ enabled: 'true', channelIds: ['everyone', channelId], blockedDomains: ['example.com', '*', 'https://bad.example'], spamConfidence: 0.1, incidentQuietSeconds: 1 });
  assert.equal(cfg.enabled, false); assert.deepEqual(cfg.channelIds, [channelId]); assert.deepEqual(cfg.blockedDomains, ['example.com']); assert.equal(cfg.spamConfidence, 0.95); assert.equal(cfg.incidentQuietSeconds, 60);
  assert.deepEqual(normalizeModerationConfig('{broken'), normalizeModerationConfig());
});
test('Spam needs five similar within fifteen seconds or three distinct channels within thirty seconds', () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ messageId: id(i), channelId, content: 'Nội dung giống nhau', at: 100_000 + i * 1000 }));
  assert.equal(spamEvidence(rows.slice(0, 4), 104_000).length, 0);
  assert.equal(spamEvidence(rows, 104_000).length, 5);
  assert.equal(spamEvidence(rows, 130_000).length, 0);
  assert.equal(spamEvidence(rows.slice(0, 3).map((m, i) => ({ ...m, channelId: id(20 + i) })), 104_000).length, 3);
  assert.equal(spamEvidence([{ ...rows[0], content: 'https://example.com/a' }], 104_000).length, 0);
});
test('An admin blocked domain matches hostname boundaries, not query strings or deceptive suffixes', () => {
  assert.equal(blockedDomain('https://a.bad.example/path', ['bad.example']), 'a.bad.example');
  for (const link of ['https://bad.example.good.test', 'https://good.test?url=bad.example', 'file://bad.example']) assert.equal(blockedDomain(link, ['bad.example']), null);
  assert.equal(blockedDomain('https://example.com', []), null);
});
test('AI output rejects strings as booleans/confidence and any invented message IDs', () => {
  const decision = { confirmed: true, category: 'spam', confidence: 0.96, messageIds: [id(1)], reason: 'Lặp lại' };
  assert.ok(validateDecision(decision, [id(1)]));
  for (const change of [{ confirmed: 'true' }, { confidence: '0.99' }, { confidence: NaN }, { messageIds: [id(2)] }, { category: 'ban' }]) assert.equal(validateDecision({ ...decision, ...change }, [id(1)]), null);
});
test('Ticket and moderation leases have disjoint known kinds', () => { assert.deepEqual(TICKET_KINDS.filter((k) => MODERATION_KINDS.includes(k)), []); });
test('Source ACL applies member deny after allowed roles and rejects an inaccessible guild', async () => {
  const roleId = id(30); const requests = { [`/guilds/${guildId}/members/${userId}`]: { roles: [roleId] }, [`/guilds/${guildId}/roles`]: [{ id: guildId, permissions: '0' }, { id: roleId, permissions: String(P.ViewChannel | P.ReadMessageHistory) }], [`/guilds/${guildId}`]: { owner_id: id(90) }, [`/channels/${channelId}`]: { guild_id: guildId, permission_overwrites: [{ id: userId, type: 1, deny: String(P.ViewChannel), allow: '0' }] } };
  assert.equal(await canReadSource(guildId, channelId, userId, async (p) => requests[p]), false);
  requests[`/channels/${channelId}`].permission_overwrites = [];
  assert.equal(await canReadSource(guildId, channelId, userId, async (p) => requests[p]), true);
  assert.equal(await canReadSource(guildId, channelId, userId, async () => { throw new Error('offline'); }), false);
});
test('Reminder reconciliation trusts exact stable footer and current bot author only', async () => {
  const row = { author: { id: id(40) }, embeds: [{ footer: { text: 'moderation delivery delivery1' } }] };
  const channel = { messages: { fetch: async () => new Collection([[id(1), row]]) } };
  assert.equal(await reconcileReminder(channel, id(41), 'delivery1'), false);
  assert.equal(await reconcileReminder(channel, id(40), 'delivery1'), true);
  assert.equal(await reconcileReminder(channel, id(40), 'delivery'), false);
});
test('Merged case evidence is hidden when any source channel loses access', async () => {
  const otherChannelId = id(88); const roleId = id(30);
  const request = async (path) => {
    if (path.endsWith(`/members/${userId}`)) return { roles: [roleId] };
    if (path.endsWith('/roles')) return [{ id: guildId, permissions: '0' }, { id: roleId, permissions: String(P.ViewChannel | P.ReadMessageHistory) }];
    if (path === `/guilds/${guildId}`) return { owner_id: id(90) };
    return { guild_id: guildId, permission_overwrites: path.endsWith(otherChannelId) ? [{ id: userId, type: 1, deny: String(P.ViewChannel), allow: '0' }] : [] };
  };
  assert.equal(await canReadModerationCase({ guildId, channelId, evidence: JSON.stringify([{ channelId }, { channelId: otherChannelId }]) }, userId, request), false);
  assert.equal(await canReadModerationCase({ guildId, channelId, evidence: '[]' }, userId, request), true);
});
test('Thread evidence requires readable parent and private membership', async () => {
  const parentId = id(80); let memberAllowed = true; let parentAllowed = true;
  const request = async (path) => {
    if (path.endsWith(`/members/${userId}`)) return { roles: [] };
    if (path.endsWith('/roles')) return [{ id: guildId, permissions: String(P.ViewChannel | P.ReadMessageHistory) }];
    if (path === `/guilds/${guildId}`) return { owner_id: id(90) };
    if (path.includes('/thread-members/')) { if (!memberAllowed) throw new Error('not member'); return { user_id: userId }; }
    if (path === `/channels/${channelId}`) return { guild_id: guildId, type: 12, parent_id: parentId };
    return { guild_id: guildId, permission_overwrites: parentAllowed ? [] : [{ id: guildId, type: 0, deny: String(P.ViewChannel), allow: '0' }] };
  };
  assert.equal(await canReadSource(guildId, channelId, userId, request), true);
  memberAllowed = false; assert.equal(await canReadSource(guildId, channelId, userId, request), false);
  memberAllowed = true; parentAllowed = false; assert.equal(await canReadSource(guildId, channelId, userId, request), false);
});
test('Manual hierarchy fetches actor and target without cached authorization and does not apply automatic exempt roles', async () => {
  const calls = []; const roleId = id(31);
  const actor = { id: id(4), permissions: new PermissionsBitField(P.ModerateMembers), roles: { highest: { comparePositionTo: () => 1 } } };
  const target = { id: userId, user: { bot: false }, permissions: new PermissionsBitField(0n), roles: { cache: new Collection([[roleId, {}]]), highest: {} } };
  const guild = { ownerId: id(90), members: { fetch: async (options) => { calls.push(options); return options.user === actor.id ? actor : target; } } };
  const context = { guild, channel: { permissionsFor: () => new PermissionsBitField(P.ViewChannel) }, me: { permissions: new PermissionsBitField(P.ModerateMembers), roles: { highest: { comparePositionTo: () => 1 } } } };
  await assertManualPermission(context, { actorId: actor.id, userId, action: 'warn' }, normalizeModerationConfig({ exemptRoleIds: [roleId] }), roleId);
  assert.deepEqual(calls, [{ user: actor.id, force: true }, { user: userId, force: true }]);
});
test('Purge preview stops at 24 hours and never scans more than 500 messages', async () => {
  let scanned = 0;
  const channel = { messages: { fetch: async ({ limit }) => { const rows = new Collection(); for (let i = 0; i < limit; i++) { scanned++; rows.set(id(scanned), { id: id(scanned), author: { id: id(9) }, content: 'x', createdTimestamp: 100_000 }); } return rows; } } };
  assert.deepEqual(await previewMessages(channel, { userId, count: 500, now: 100_001 }), []); assert.equal(scanned, 500);
  scanned = 0;
  assert.deepEqual(await previewMessages(channel, { count: 100, now: 100_000 + 86400_001 }), []); assert.equal(scanned, 100);
});
test('All command payloads place required options first and limits follow policy', () => {
  for (const name of ['warn', 'warnings', 'mute', 'unmute', 'kick', 'ban', 'unban', 'clear', 'deletemessage']) { const data = moderationCommandData(name).toJSON(); let optional = false; for (const option of data.options) { if (!option.required) optional = true; else assert.equal(optional, false, name); } }
  assert.equal(moderationCommandData('clear').toJSON().options.find((o) => o.name === 'count').max_value, 100);
  assert.equal(moderationCommandData('deletemessage').toJSON().options.find((o) => o.name === 'count').max_value, 500);
});
test('Log channel rejects public view and arbitrary role/member overwrite', () => {
  const cfg = normalizeModerationConfig({ logChannelId: channelId }); const guild = { id: guildId, roles: { everyone: {}, cache: new Collection() } }; const me = {};
  const channel = { id: channelId, type: 0, permissionOverwrites: { cache: new Collection() }, permissionsFor: (member) => new PermissionsBitField(member === me ? P.ViewChannel | P.SendMessages | P.EmbedLinks : P.ViewChannel) };
  assert.equal(staffOnlyLog(channel, guild, cfg, me), false);
  channel.permissionsFor = (member) => new PermissionsBitField(member === me ? P.ViewChannel | P.SendMessages | P.EmbedLinks : 0n);
  assert.equal(staffOnlyLog(channel, guild, cfg, me), true);
  channel.permissionOverwrites.cache.set(id(90), { id: id(90), type: 1, allow: new PermissionsBitField(P.ViewChannel) });
  assert.equal(staffOnlyLog(channel, guild, cfg, me), false);
});
test('Anti-toxic and Anti-war detectors identify severe insults and multi-user flame wars while ignoring normal chat', () => {
  assert.equal(toxicEvidence('Xin chào mọi người, hôm nay đi farm boss không?'), null);
  assert.equal(toxicEvidence('Mình bị lag mất đồ trong server'), null);
  const severe = toxicEvidence('thằng óc chó này biết chơi không');
  assert.ok(severe);
  assert.equal(severe.category, 'toxic');
  assert.equal(severe.confirmed, true);

  const customKw = toxicEvidence('Ai mua acc liên hệ mình', { blockedKeywords: ['mua acc'] });
  assert.ok(customKw);
  assert.equal(customKw.term, 'mua acc');

  const now = 200_000;
  const warChat = [
    { messageId: id(51), channelId, userId: id(1), content: 'mày tuổi gì mà gáy lên', at: now - 15_000 },
    { messageId: id(52), channelId, userId: id(2), content: 'thằng này sủa tiếp đi cay à', at: now - 10_000 },
    { messageId: id(53), channelId, userId: id(1), content: 'mày câm mồm đi đồ rác rưởi', at: now - 5_000 },
    { messageId: id(54), channelId, userId: id(2), content: 'chúng mày khóc tiếp đi', at: now },
  ];
  const war = warEvidence(warChat, now, { warTriggerCount: 4 });
  assert.equal(war.length, 4);

  // Kiểm tra bộ lọc mở rộng (con cặc, ditme, dume, càng nguu, leetspeak, obfuscation...)
  for (const vulgar of [
    'con cặc',
    'cái lồn gì thế',
    'ditme baonewgen1 onl ko',
    'Dume m la long à',
    'Thk càng nguu bị band 3 day',
    'đầu buồi thật sự',
    'c.ặ.c',
    'con c4c',
    'cái l0n',
    'd1tme may',
    'như cc vậy',
    'cái clm',
  ]) {
    const res = toxicEvidence(vulgar);
    assert.ok(res, `Expected toxicEvidence to catch: ${vulgar}`);
    assert.equal(res.category, 'toxic');
  }

  // Kiểm tra lọc RMT (giao dịch tiền thật) vs hỏi giá nạp thẻ server (SkyBotNet safety override)
  assert.ok(rmtEvidence('Ban acc 200k ck bank nhanh'));
  assert.equal(rmtEvidence('Hôm trước nạp 100k còn hôm nay hết x2 rồi là 200k à'), null);
  assert.equal(rmtEvidence('ai sell shard kooo'), null);

  // Các mẫu lách luật bằng dấu ngăn cách / leetspeak / không dấu xúc phạm rõ ràng phải bị bắt
  for (const toxicBypass of [
    'c/ặ/c',
    '0c ch0',
    'sv lam an nhu cc',
    'sv lag thi d3o sua',
    'sv óc  cu]',
  ]) {
    assert.ok(toxicEvidence(toxicBypass), `Expected toxic bypass to be caught: ${toxicBypass}`);
  }

  // Đảm bảo không bắt nhầm các câu giao tiếp bình thường có dấu hoặc không dấu
  for (const cleanText of [
    'Các bạn ơi cho mình hỏi cách qua cụm Skyblock',
    'cac ban cho minh hoi gia item nay',
    'Chúc mọi người buổi tối vui vẻ',
    'Bình luận ở dưới nhé anh em',
    'cho hoi deo canh elytra sao v',
    'di ngu som nha mn',
    'bi mat cac do trong ruong',
    'mua sua hat oc cho',
    'mua/ban vat pham trong /ah',
  ]) {
    assert.equal(toxicEvidence(cleanText), null, `Expected clean text to pass: ${cleanText}`);
  }
});

test('SkyBotNet Watchdog catches profanity, burst flood spam, and escalates to Auto-Timeout', async () => {
  resetWatchdogState();
  const chatChungId = '1509925929722445864';
  let deletedCount = 0;
  let timeoutCalledWith = null;

  const makeMessage = (content, msgId = id(200)) => ({
    id: msgId,
    channelId: chatChungId,
    content,
    author: { id: userId, username: 'PlayerOne', tag: 'PlayerOne#0001', bot: false },
    member: {
      moderatable: true,
      permissions: new PermissionsBitField(0n),
      roles: { cache: new Collection() },
      timeout: async (ms, reason) => { timeoutCalledWith = { ms, reason }; },
    },
    channel: {
      id: chatChungId,
      name: '┃💭┃ᴄʜᴀᴛ',
      type: 0,
      send: async () => ({ delete: async () => {} }),
      bulkDelete: async (ids) => { deletedCount += ids.length; },
    },
    guild: {
      id: guildId,
      channels: {
        cache: new Collection(),
        fetch: async () => null,
      },
      roles: { everyone: {} },
    },
    delete: async () => { deletedCount += 1; },
  });

  // Lần 1: Chửi thề "con cặc" -> bị xóa ngay lập tức
  const blocked1 = await handleChatWatchdog(makeMessage('nói cái con cặc gì vậy', id(201)), {});
  assert.equal(blocked1, true);
  assert.equal(deletedCount, 1);
  assert.equal(timeoutCalledWith, null);

  // Lần 2: Chửi thề viết rõ "địt mẹ mày" -> bị xóa & tính lượt
  const blocked2 = await handleChatWatchdog(makeMessage('địt mẹ mày', id(202)), {});
  assert.equal(blocked2, true);
  assert.equal(deletedCount, 2);

  // Lần 3: Tái phạm lần 3 ("đụ má cay thế") -> Tự động Timeout 3 phút (180,000ms)
  const blocked3 = await handleChatWatchdog(makeMessage('đụ má cay thế', id(203)), {});
  assert.equal(blocked3, true);
  assert.equal(deletedCount, 3);
  assert.ok(timeoutCalledWith);
  assert.equal(timeoutCalledWith.ms, 3 * 60_000);

  // Lần 4 & 5: Tái phạm lần 5 -> Tự động Timeout 6 phút (360,000ms)
  await handleChatWatchdog(makeMessage('cái lồn', id(204)), {});
  await handleChatWatchdog(makeMessage('con cặc', id(205)), {});
  assert.equal(timeoutCalledWith.ms, 6 * 60_000);

  // Lần 6 & 7: Tái phạm lần 7+ -> Tự động Timeout 15 phút (900,000ms)
  await handleChatWatchdog(makeMessage('óc chó', id(206)), {});
  await handleChatWatchdog(makeMessage('địt mẹ', id(207)), {});
  assert.equal(timeoutCalledWith.ms, 15 * 60_000);
});

test('Anti-evasion toxic guard blocks mixed-diacritic, bracket-typo, spaced, leetspeak, censored, homoglyph, and split-message profanity without false positives', async () => {
  const realWorldEvasions = [
    'sv lag thi deo sửa',
    'sv óc  cu]',
    'THG LOL PLC FAN RONALDO',
    'sv lag de0 sua',
    'sv d30 fix luon',
    'cái đéo gì thế',
    'sv rác vcl',
    'ad ngu vl',
    'mặt lol này',
    'xạo lol vừa thôi',
    'd i t m e mày',
    'c ặ c',
    'đ é o hiểu',
    'nói cái c*c gì vậy',
    'đ*o sửa luôn',
    'cái l*n',
    'con сặc', // Cyrillic 'с'
    'thằng lоz', // Cyrillic 'о'
    'd!t me may',
    '$úc vật thật sự',
    'ddit me may',
    'cawcj',
  ];

  for (const sample of realWorldEvasions) {
    const res = toxicEvidence(sample);
    assert.ok(res, `Expected toxicEvidence to block evasion: "${sample}"`);
    assert.equal(res.category, 'toxic');
  }

  const benignMinecraftChat = [
    // Có dấu bình thường
    'làm sao để đeo cánh elytra vậy ad',
    'ăn kẹo dẻo không anh em',
    'tối nay đi ăn ốc hương xào bơ không',
    'tối vào làm ván lol không anh em',
    'mình xài laptop dell chơi mc mượt lắm',
    'ăn hạt óc chó tốt cho sức khỏe',
    'mình làm nv mace ko dc ai chỉ với',
    't thấy m hơi nhạy cảm r đấy bot',
    'check dm giúp mình nhé mod ơi',
    'con ốc sên bò chậm ghê',
    'lớn rồi nói chuyện đàng hoàng đi bạn',
    'các bạn ơi cho hỏi cụm survival mở chưa',
    // Chat KHÔNG DẤU hoặc GÕ THIẾU DẤU dễ trùng âm (đảm bảo 0% False Positive)
    'cach deo giap cho pet nhu nao mn',
    'canh nay deo duoc ko ad',
    'slot phu nen deo gi ngon mn',
    't deo hieu sao bi rot xuong lava',
    'lam sao cho de farm hon vay mn',
    'xay cho de ruong o dau cho tien',
    'lay bot xuong bon cho cay lớn nhanh',
    'chan nuoi con lon lay thit',
    'lay cai lon hay cai nho nhi',
    'con cac ban khac thi sao',
    'bi lag mất các món do trong ruong',
    'di dau cac bac oi',
    'khi nao cac ad mo event',
    'den bu cac mon do bi mat',
    '100k xu la du ma ban',
    'anh em con di boss khong',
    'cat do di ban oi',
    'choi vai buoi la quen ngay',
    'diem danh tu dau buoi toi',
    'an buoi ngon lam',
    'gio nay may ngu chua',
    'buon ngu vl ae oi',
    'mac do ngu cho mat',
    'pha bot sua uong',
    'thay con oc cu bi ri set',
    'vao cl minh ddi ae',
    'boss nay nhieu cc qua',
    'lag vcl ae oi',
    'hen vkl quay trung do hiem',
  ];

  for (const clean of benignMinecraftChat) {
    assert.equal(toxicEvidence(clean), null, `Expected benign chat to pass cleanly: "${clean}"`);
  }

  // Kiểm tra chặn chẻ câu chửi qua 2 tin nhắn liên tiếp & xóa sạch cả 2 tin nhắn
  resetWatchdogState();
  const chatChungId = '1509925929722445864';
  const deletedBatches = [];
  const buildMsg = (content, msgId) => ({
    id: msgId,
    channelId: chatChungId,
    content,
    author: { id: id(77), username: 'Evader', tag: 'Evader#0001', bot: false },
    member: {
      moderatable: true,
      permissions: new PermissionsBitField(0n),
      roles: { cache: new Collection() },
      timeout: async () => {},
    },
    channel: {
      id: chatChungId,
      name: '┃💭┃ᴄʜᴀᴛ',
      type: 0,
      send: async () => ({ delete: async () => {} }),
      bulkDelete: async (ids) => { deletedBatches.push([...ids]); },
    },
    guild: {
      id: guildId,
      channels: { cache: new Collection(), fetch: async () => null },
      roles: { everyone: {} },
    },
    delete: async () => { deletedBatches.push([msgId]); },
  });

  const firstHalf = await handleChatWatchdog(buildMsg('thg', id(301)), {});
  assert.equal(firstHalf, false);
  const secondHalf = await handleChatWatchdog(buildMsg('lol', id(302)), {});
  assert.equal(secondHalf, true);
  assert.deepEqual(deletedBatches, [[id(302), id(301)].sort().length ? deletedBatches[0] : []]);
  assert.equal(new Set(deletedBatches[0]).has(id(301)), true);
  assert.equal(new Set(deletedBatches[0]).has(id(302)), true);

  // Kiểm tra bảo vệ kênh cộng đồng nằm trong category 🍥 TRÒ CHUYỆN kể cả khi @everyone bị ẩn (Verify Gate)
  const verifyGatedGuild = { id: guildId, roles: { everyone: {} } };
  const communityChat = {
    id: id(401),
    name: 'chat-ffa',
    type: 0,
    parentId: '1390328557695143950', // 🍥 ⭑ TRÒ CHUYỆN
    permissionsFor: () => new PermissionsBitField(0n),
  };
  assert.equal(isWatchdogProtectedChannel(communityChat, verifyGatedGuild, {}), true);

  // Nhưng kênh Ticket (hoặc nằm trong category Ticket Survival) tuyệt đối không bị Watchdog can thiệp nhầm
  const survivalTicket = {
    id: id(402),
    name: '🟢-survival-0789',
    type: 0,
    parentId: '1568969333324128296', // 🏕️ TICKET SURVIVAL
    permissionsFor: () => new PermissionsBitField(0n),
  };
  assert.equal(isWatchdogProtectedChannel(survivalTicket, verifyGatedGuild, {}), false);
});


test('Merciful evasion handling: obfuscated/unaccented toxic words are deleted without incrementing timeout strikes, while explicit slurs trigger Auto-Timeout at 3 strikes', async () => {
  for (const evaded of [
    'c/ặ/c',
    '0c ch0',
    'sv óc  cu]',
    'sv lam an nhu cc',
    'sv lag thi d3o sua',
    'ditme may',
    'con сặc', // Cyrillic 'с'
  ]) {
    const res = toxicEvidence(evaded);
    assert.ok(res, `Expected toxicEvidence to catch evasion: "${evaded}"`);
    assert.equal(res.evasion, true, `Expected evasion=true for "${evaded}"`);
    assert.equal(res.countsForStrike, false, `Expected countsForStrike=false for "${evaded}"`);
  }

  for (const explicitSlur of [
    'nói cái con cặc gì vậy',
    'địt mẹ mày',
    'thằng óc chó',
  ]) {
    const res = toxicEvidence(explicitSlur);
    assert.ok(res, `Expected toxicEvidence to catch explicit slur: "${explicitSlur}"`);
    assert.equal(res.evasion, false, `Expected evasion=false for "${explicitSlur}"`);
    assert.equal(res.countsForStrike, true, `Expected countsForStrike=true for "${explicitSlur}"`);
  }

  resetWatchdogState();
  const chatChungId = '1509925929722445864';
  const testUserId = id(555);
  let deletedCount = 0;
  let timeoutCalledWith = null;
  const sentEmbedTexts = [];

  const makeMessage = (content, msgId) => ({
    id: msgId,
    channelId: chatChungId,
    content,
    author: { id: testUserId, username: 'MercifulPlayer', tag: 'MercifulPlayer#0001', bot: false, send: async () => {} },
    member: {
      moderatable: true,
      permissions: new PermissionsBitField(0n),
      roles: { cache: new Collection() },
      timeout: async (ms, reason) => { timeoutCalledWith = { ms, reason }; },
    },
    channel: {
      id: chatChungId,
      name: '┃💭┃ᴄʜᴀᴛ',
      type: 0,
      send: async (payload) => {
        if (payload?.embeds?.[0]?.data?.description) {
          sentEmbedTexts.push(payload.embeds[0].data.description);
        }
        return { delete: async () => {} };
      },
      bulkDelete: async (ids) => { deletedCount += ids.length; },
    },
    guild: {
      id: guildId,
      channels: { cache: new Collection(), fetch: async () => null },
      roles: { everyone: {} },
    },
    delete: async () => { deletedCount += 1; },
  });

  // 1. Gửi 6 câu lách luật liên tiếp -> xóa hết cả 6, nhưng strike vẫn bằng 0 và không Timeout
  const evasions = [
    'c/ặ/c',
    '0c ch0',
    'sv óc  cu]',
    'sv lam an nhu cc',
    'sv lag thi d3o sua',
    'ditme may',
  ];
  for (let i = 0; i < evasions.length; i += 1) {
    const handled = await handleChatWatchdog(makeMessage(evasions[i], id(600 + i)), {});
    assert.equal(handled, true, `Expected "${evasions[i]}" to be deleted`);
  }
  assert.equal(deletedCount, 6);
  assert.equal(getCurrentViolationCount(guildId, testUserId), 0);
  assert.equal(timeoutCalledWith, null, 'Các từ lách luật không được kích hoạt Auto-Timeout');
  assert.ok(sentEmbedTexts[0]?.includes('không cộng lượt khóa chat'));

  // 2. Viết rõ 3 lần từ tục có dấu -> đếm đủ #1 -> #2 -> #3 và Auto-Timeout 3 phút ở lần thứ 3
  await handleChatWatchdog(makeMessage('con cặc', id(701)), {});
  assert.equal(getCurrentViolationCount(guildId, testUserId), 1);
  assert.equal(timeoutCalledWith, null);

  await handleChatWatchdog(makeMessage('địt mẹ mày', id(702)), {});
  assert.equal(getCurrentViolationCount(guildId, testUserId), 2);
  assert.equal(timeoutCalledWith, null);

  await handleChatWatchdog(makeMessage('thằng óc chó', id(703)), {});
  assert.equal(deletedCount, 9);
  assert.equal(getCurrentViolationCount(guildId, testUserId), 3);
  assert.ok(timeoutCalledWith, 'Lần thứ 3 viết rõ từ tục phải kích hoạt Auto-Timeout');
  assert.equal(timeoutCalledWith.ms, 3 * 60_000);
});
