import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Collection, PermissionsBitField } from 'discord.js';
import { PrismaClient } from '../src/generated/client/index.js';
import { normalizeModerationConfig } from '../src/moderation/config.js';
import { blockedDomain, discordInviteCodes, isSelectedModerationChannel, spamEvidence, MODERATION_KINDS, TICKET_KINDS } from '../src/moderation/policy.js';
import { inspectDiscordInvites } from '../src/moderation/invites.js';
import { buildModerationObservation, observeModerationMessage } from '../src/bot/handlers/moderation-observer.js';
import { moderationApi } from '../src/bot/handlers/moderation-client.js';
import { observeModeration, moderationConfigForGuild, cleanupModeration } from '../src/services/moderation-service.js';
import { enqueueBotAction, leaseBotActions } from '../src/services/botActionOutbox.js';

const id = n => String(200000000000000000n + BigInt(n));
const guildId = id(1), channelId = id(2), channels = [channelId, id(3), id(4)];
let serial = 100, directory, db;
const freshUser = () => id(++serial);
const time = Date.UTC(2026, 9, 10, 12);
const selectedConfig = (overrides = {}) => ({ moderationConfig: { enabled: true, channelIds: channels, blockedDomains: ['blocked.test'], ...overrides } });
function message(userId, messageId, content, source = channelId, at = time) {
  const guild = { id: guildId, ownerId: id(90), roles: { everyone: {} }, members: { me: {} } };
  const member = { id: userId, guild, user: { bot: false }, permissions: new PermissionsBitField(0n), roles: { cache: new Collection() } };
  return { id: messageId, guild, guildId, channelId: source, member, author: { id: userId, bot: false }, content, createdTimestamp: at,
    channel: { id: source, type: 0, name: 'chat-member', permissionsFor: subject => ({ has: () => subject === guild.members.me }) } };
}
const row = (userId, messageId, content, source = channelId, at = time) => ({ guildId, userId, channelId: source, messageId, content, createdTimestamp: at, receivedAt: at });
function serviceDb(config) {
  return { guildConfig: { findUnique: async () => config }, ticket: db.ticket, $transaction: db.$transaction.bind(db) };
}
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'deterministic-moderation-'));
  const path = join(directory, 'tests.db');
  const migrations = new URL('../prisma/migrations/', import.meta.url);
  const folders = (await readdir(migrations, { withFileTypes: true })).filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  const sql = await Promise.all(folders.map(entry => readFile(new URL(`${entry.name}/migration.sql`, migrations), 'utf8')));
  let sqlite;
  try { sqlite = await import('node:sqlite'); } catch { /* Node 18 uses the same fallback as existing delivery tests. */ }
  if (sqlite) {
    const connection = new sqlite.DatabaseSync(path);
    try { for (const statement of sql) connection.exec(statement); assert.deepEqual(connection.prepare('PRAGMA foreign_key_check').all(), []); } finally { connection.close(); }
  } else {
    const result = spawnSync(process.env.PYTHON || 'python3', ['-c', 'import json,sqlite3,sys\np=json.load(sys.stdin)\nc=sqlite3.connect(p["path"])\nfor s in p["sql"]: c.executescript(s)\nassert not list(c.execute("PRAGMA foreign_key_check"))\nc.close()'], { input: JSON.stringify({ path, sql }), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  db = new PrismaClient({ datasources: { db: { url: `file:${path.replaceAll('\\', '/')}` } } });
  await db.$connect();
});
beforeEach(async () => { await db.botActionDelivery.deleteMany(); await db.moderationCase.deleteMany(); });
after(async () => { await db?.$disconnect(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('only explicit selected text channels readable by the bot qualify, including member-gated channels', () => {
  const source = message(freshUser(), id(1000), 'hello');
  const config = normalizeModerationConfig(selectedConfig().moderationConfig);
  assert.equal(source.channel.permissionsFor(source.guild.roles.everyone).has('ViewChannel'), false);
  assert.equal(isSelectedModerationChannel(source.channel, source.guild, config), true);
  for (const channel of [{ ...source.channel, id: id(999) }, { ...source.channel, type: 11 }, { ...source.channel, name: 'ticket-1234' }, { ...source.channel, permissionsFor: () => ({ has: () => false }) }]) {
    assert.equal(isSelectedModerationChannel(channel, source.guild, config), false);
  }
});

test('clean selected member chat stays local and makes no moderation API request', () => {
  const original = moderationApi.request;
  let calls = 0;
  moderationApi.request = async () => { calls++; throw new Error('Unexpected moderation request'); };
  try {
    for (const aiConfig of [{}, { aiAdminOnly: true }]) {
      const source = message(freshUser(), id(++serial), 'Xin chào mọi người, hôm nay chơi gì?', channelId, Date.now());
      assert.equal(buildModerationObservation(source, { ...selectedConfig(), ...aiConfig }), null);
      observeModerationMessage(source, { ...selectedConfig(), ...aiConfig });
    }
    assert.equal(calls, 0);
  } finally { moderationApi.request = original; }
});

test('five similar messages in fifteen seconds are actionable while four are insufficient', () => {
  const userId = freshUser(); let result;
  for (let i = 0; i < 5; i++) {
    result = buildModerationObservation(message(userId, id(1100 + i), 'Spam nội dung giống nhau', channelId, time + i * 2000), selectedConfig(), time + i * 2000);
    if (i < 4) assert.equal(result, null);
  }
  assert.equal(result.history.length, 5);
  assert.equal(spamEvidence(result.history, time + 8000).length, 5);
});

test('the same user repeating across three selected channels forwards retained local history', () => {
  const userId = freshUser(); let result;
  for (let i = 0; i < 3; i++) {
    result = buildModerationObservation(message(userId, id(1200 + i), 'Mua đồ giúp mình', channels[i], time + i * 10_000), selectedConfig(), time + i * 10_000);
    if (i < 2) assert.equal(result, null);
  }
  assert.deepEqual(result.history.map(item => item.channelId), channels);
});

test('duplicate events and edited messages count once toward local repetition', () => {
  const userId = freshUser(); const source = message(userId, id(1300), 'First content');
  assert.equal(buildModerationObservation(source, selectedConfig(), time), null);
  for (let i = 0; i < 6; i++) assert.equal(buildModerationObservation(source, selectedConfig(), time), null);
  source.content = 'Edited content'; source.editedTimestamp = time + 1000;
  assert.equal(buildModerationObservation(source, selectedConfig(), time + 1000), null);
  for (let i = 1; i < 4; i++) assert.equal(buildModerationObservation(message(userId, id(1300 + i), 'Edited content', channelId, time + 1000 + i * 1000), selectedConfig(), time + 1000 + i * 1000), null);
  assert.equal(buildModerationObservation(message(userId, id(1304), 'Edited content', channelId, time + 5000), selectedConfig(), time + 5000).history.length, 5);
});

test('spam evidence respects the fifteen and thirty second windows', () => {
  const five = Array.from({ length: 5 }, (_, i) => ({ content: 'repeated', channelId, at: time - 16_000 + i }));
  assert.deepEqual(spamEvidence(five, time), []);
  assert.deepEqual(spamEvidence(channels.map(source => ({ content: 'repeated', channelId: source, at: time - 30_001 })), time), []);
});

test('domain and invite host boundaries reject deceptive lookalikes', () => {
  assert.equal(blockedDomain('https://sub.blocked.test/path', ['blocked.test']), 'sub.blocked.test');
  for (const url of ['https://blocked.test.evil.test', 'https://notblocked.test', 'https://blocked.test@safe.test', 'https://safe.test/blocked.test']) assert.equal(blockedDomain(url, ['blocked.test']), null);
  assert.deepEqual(discordInviteCodes('https://discord.gg/RealCode https://discord.com/invite/OtherCode'), ['RealCode', 'OtherCode']);
  for (const content of ['https://discord.gg.evil.test/Code', 'https://evildiscord.gg/Code', 'https://safe.test/discord.gg/Code', 'https://discord.gg@evil.test/Code', 'https://discord.com.evil.test/invite/Code']) assert.deepEqual(discordInviteCodes(content), [], content);
});

test('invite resolution allows same guild and approved codes and sends unknown targets only to review', async () => {
  const config = normalizeModerationConfig(selectedConfig({ allowedInviteCodes: ['Approved'] }).moderationConfig);
  let calls = 0;
  const read = async () => { calls++; return guildId; };
  assert.equal(await inspectDiscordInvites('discord.gg/Approved', config, guildId, read), null);
  assert.equal(calls, 0);
  assert.equal(await inspectDiscordInvites('discord.gg/SameGuild', config, guildId, read), null);
  assert.equal(calls, 1);
  assert.deepEqual(await inspectDiscordInvites('discord.gg/External', config, guildId, async () => id(999)), { code: 'External', status: 'blocked' });
  assert.deepEqual(await inspectDiscordInvites('discord.gg/Unknown', config, guildId, async () => null), { code: 'Unknown', status: 'review' });
  assert.deepEqual(await inspectDiscordInvites('discord.gg/Offline', config, guildId, async () => { throw new Error('offline'); }), { code: 'Offline', status: 'review' });
});

test('service clean chat never calls a model even if legacy AI toggle is enabled', async () => {
  let calls = 0;
  for (const policy of [{}, { aiAdminOnly: true }]) {
    const result = await observeModeration(row(freshUser(), id(++serial), 'Ordinary player chat'), { db: serviceDb({ ...selectedConfig({ aiEnabled: true }), ...policy }), complete: async () => { calls++; throw new Error('Unexpected model'); }, inspectInvites: async () => null });
    assert.equal(result, null);
  }
  assert.equal(calls, 0); assert.equal(await db.moderationCase.count(), 0);
});

test('supplied cross-channel local history creates one deterministic spam case without model calls', async () => {
  const userId = freshUser();
  const history = channels.map((source, i) => ({ messageId: id(1400 + i), channelId: source, content: 'Same text', at: time - 20_000 + i * 10_000 }));
  let calls = 0;
  const result = await observeModeration({ ...row(userId, id(1402), 'Same text', channels[2]), history }, { db: serviceDb(selectedConfig()), complete: async () => { calls++; throw new Error('Unexpected model'); } });
  assert.equal(result.category, 'spam'); assert.equal(result.confidence, 1); assert.equal(result.provider, null); assert.equal(calls, 0);
  assert.deepEqual(JSON.parse(result.messageIds), history.map(item => item.messageId));
  assert.equal(await db.botActionDelivery.count({ where: { kind: 'moderation-delete' } }), 3);
});

test('supplied outside-channel history cannot authorize spam deletion', async () => {
  const userId = freshUser();
  const history = [channelId, id(999), id(998)].map((source, i) => ({ messageId: id(1500 + i), channelId: source, content: 'Same text', at: time }));
  assert.equal(await observeModeration({ ...row(userId, id(1500), 'Same text'), history }, { db: serviceDb(selectedConfig()), inspectInvites: async () => null }), null);
  assert.equal(await db.botActionDelivery.count(), 0);
});

test('old server-side history in channels removed from the allowlist cannot authorize deletion', async () => {
  const userId = freshUser(); let config = selectedConfig();
  const dependencies = { db: serviceDb(config), inspectInvites: async () => null };
  for (let i = 0; i < 2; i++) assert.equal(await observeModeration(row(userId, id(1600 + i), 'Same text', channels[i], time + i * 1000), dependencies), null);
  config = selectedConfig({ channelIds: [channels[2]] });
  assert.equal(await observeModeration(row(userId, id(1602), 'Same text', channels[2], time + 2000), { ...dependencies, db: serviceDb(config) }), null);
  assert.equal(await db.botActionDelivery.count(), 0);
});

test('unresolved invite creates review without delete or reminder; external invite is confirmed', async () => {
  const review = await observeModeration(row(freshUser(), id(1700), 'discord.gg/Unknown'), { db: serviceDb(selectedConfig()), inspectInvites: async () => ({ code: 'Unknown', status: 'review' }) });
  assert.equal(review.status, 'REVIEW'); assert.equal(await db.botActionDelivery.count(), 0);
  const blocked = await observeModeration(row(freshUser(), id(1701), 'discord.gg/External'), { db: serviceDb(selectedConfig()), inspectInvites: async () => ({ code: 'External', status: 'blocked' }) });
  assert.equal(blocked.status, 'CONFIRMED');
  assert.equal(await db.botActionDelivery.count({ where: { kind: 'moderation-delete' } }), 1);
  assert.equal(await db.botActionDelivery.count({ where: { kind: 'moderation-remind' } }), 1);
});

test('service duplicate domain events do not create a second case or delivery', async () => {
  const source = row(freshUser(), id(1800), 'https://blocked.test'); const dependencies = { db: serviceDb(selectedConfig()) };
  const first = await observeModeration(source, dependencies); assert.ok(first);
  const count = await db.botActionDelivery.count();
  assert.equal(await observeModeration(source, dependencies), null);
  assert.equal(await db.moderationCase.count(), 1); assert.equal(await db.botActionDelivery.count(), count);
});

test('admin-only mode forces timeout and slowmode off despite configured legacy values', async () => {
  const userId = freshUser();
  const config = { aiAdminOnly: true, ...selectedConfig({ autoTimeoutSpam: true, slowmodeEnabled: true, aiEnabled: true }) };
  const dependencies = { db: serviceDb(config) };
  const normalized = (await moderationConfigForGuild(guildId, dependencies.db)).config;
  assert.equal(normalized.autoTimeoutSpam, false); assert.equal(normalized.slowmodeEnabled, false); assert.equal(normalized.aiEnabled, false);
  for (let burst = 0; burst < 3; burst++) {
    const at = time + burst * 61_000;
    const history = Array.from({ length: 5 }, (_, i) => ({ messageId: id(1900 + burst * 10 + i), channelId, content: 'Repeated burst', at: at - 4000 + i * 1000 }));
    const incident = await observeModeration({ ...row(userId, history.at(-1).messageId, 'Repeated burst', channelId, at), history }, dependencies);
    assert.ok(incident);
    await db.moderationCase.update({ where: { id: incident.id }, data: { reminderDeliveredAt: new Date(at) } });
  }
  assert.equal(await db.moderationCase.count(), 3);
  assert.equal(await db.botActionDelivery.count({ where: { kind: { in: ['moderation-timeout', 'moderation-slowmode'] } } }), 0);
});

test('reminder cooldown is per user across incident categories and channels', async () => {
  const userId = freshUser(); const dependencies = { db: serviceDb(selectedConfig()), inspectInvites: async () => ({ code: 'External', status: 'blocked' }) };
  await observeModeration(row(userId, id(2000), 'https://blocked.test'), dependencies);
  await observeModeration(row(userId, id(2001), 'discord.gg/External', channels[1], time + 1000), dependencies);
  assert.equal(await db.moderationCase.count(), 2);
  assert.equal(await db.botActionDelivery.count({ where: { kind: 'moderation-remind' } }), 1);
  await observeModeration(row(freshUser(), id(2002), 'https://blocked.test', channels[1], time + 1000), dependencies);
  assert.equal(await db.botActionDelivery.count({ where: { kind: 'moderation-remind' } }), 2);
});

test('moderation leases and retention preserve ticket/admin reply actions and source ACL metadata', async () => {
  const old = time - 31 * 86400_000;
  const incident = await observeModeration(row(freshUser(), id(2100), 'https://blocked.test', channelId, old), { db: serviceDb(selectedConfig()) });
  for (const kind of ['sla-breach', 'admin-ticket-reply']) await enqueueBotAction(db, { dedupeKey: kind, kind, channelId, payload: { privateText: 'Preserved ticket action' } });
  await db.botActionDelivery.updateMany({ where: { kind: { startsWith: 'moderation-' } }, data: { createdAt: new Date(old) } });
  const moderation = await leaseBotActions({ db, kinds: MODERATION_KINDS });
  assert.ok(moderation.every(action => action.kind.startsWith('moderation-')));
  const tickets = await leaseBotActions({ db, kinds: TICKET_KINDS });
  assert.deepEqual(tickets.map(action => action.kind).sort(), ['admin-ticket-reply', 'sla-breach']);
  await cleanupModeration(db, time);
  const retained = await db.moderationCase.findUnique({ where: { id: incident.id } });
  assert.equal(retained.reason, '');
  assert.deepEqual(JSON.parse(retained.evidence), [{ channelId, messageId: id(2100), at: old }]);
  for (const kind of ['sla-breach', 'admin-ticket-reply']) assert.equal(JSON.parse((await db.botActionDelivery.findUnique({ where: { dedupeKey: kind } })).payload).privateText, 'Preserved ticket action');
  await cleanupModeration(db, time + 60 * 86400_000);
  assert.equal(await db.moderationCase.findUnique({ where: { id: incident.id } }), null);
  assert.equal(await db.botActionDelivery.count({ where: { kind: { in: TICKET_KINDS } } }), 2);
});
