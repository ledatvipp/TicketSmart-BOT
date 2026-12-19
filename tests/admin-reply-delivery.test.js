import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Collection } from 'discord.js';
import { executeAdminReply } from '../src/bot/jobs/admin-reply.js';

const guildId = '300000000000000001', channelId = '300000000000000002', actorId = '300000000000000003', botId = '300000000000000004';
const action = { draftId: 'approved-draft', ticketId: 'reply-ticket', guildId, channelId, actorId, deliveryId: 'reply-delivery', attempt: 1, content: 'Outbox text must not be trusted' };
function harness() {
  const calls = { sends: [], reads: 0, member: 0, fetches: 0 };
  let botAllowed = true, actorAllowed = true, actorExists = true;
  let approved = { ...action, actorName: 'Staff', content: 'Reviewed and edited answer' }, readError, messages = new Collection();
  const me = { id: botId }, actor = { id: actorId };
  const channel = { guildId, isTextBased: () => true, permissionsFor: subject => ({ has: () => subject === me ? botAllowed : actorAllowed }),
    send: async payload => { calls.sends.push(payload); return { id: '300000000000000010' }; }, messages: { fetch: async () => { calls.fetches++; return messages; } } };
  const guild = { channels: { fetch: async (id, options) => { assert.equal(id, channelId); assert.equal(options.force, true); return channel; } },
    members: { fetchMe: async options => { assert.equal(options.force, true); return me; }, fetch: async options => { calls.member++; assert.equal(options.user, actorId); assert.equal(options.force, true); return actorExists ? actor : null; } } };
  const client = { user: { id: botId }, guilds: { fetch: async id => { assert.equal(id, guildId); return guild; } } };
  return { calls, channel, execute: overrides => executeAdminReply(client, { ...action, ...overrides }, { readApproved: async id => { calls.reads++; assert.equal(id, action.draftId); if (readError) throw readError; return approved; } }),
    set botAllowed(value) { botAllowed = value; }, set actorAllowed(value) { actorAllowed = value; }, set actorExists(value) { actorExists = value; }, set approved(value) { approved = value; }, set readError(value) { readError = value; }, set messages(value) { messages = value; } };
}

test('reply sends current approved edited text once with stable nonce, explicit staff identity and no mentions', async () => {
  const f = harness(); const result = await f.execute();
  assert.deepEqual(result, { outcome: 'sent', delivered: true, discordMessageId: '300000000000000010' });
  assert.equal(f.calls.reads, 1); assert.equal(f.calls.member, 1); assert.equal(f.calls.sends.length, 1);
  const payload = f.calls.sends[0], embed = payload.embeds[0].toJSON();
  assert.equal(embed.description, 'Reviewed and edited answer'); assert.equal(embed.author.name, 'Staff · Staff'); assert.equal(embed.footer.text, 'Phản hồi approved-draft');
  assert.match(payload.nonce, /^[a-f0-9]{24}$/); assert.equal(payload.enforceNonce, true); assert.deepEqual(payload.allowedMentions, { parse: [] });
});

test('current bot channel permissions and guild identity fail before approved text is read', async () => {
  for (const change of [f => { f.botAllowed = false; }, f => { f.channel.guildId = 'wrong-guild'; }, f => { f.channel.isTextBased = () => false; }]) {
    const f = harness(); change(f); await assert.rejects(f.execute(), /quyền gửi/); assert.equal(f.calls.reads, 0); assert.equal(f.calls.sends.length, 0);
  }
});

test('approval binds draft, ticket, guild, channel and actor; tuple mismatch never sends', async () => {
  for (const key of ['draftId', 'ticketId', 'guildId', 'channelId', 'actorId']) {
    const f = harness(); f.approved = { ...action, content: 'approved', [key]: 'different-value' };
    assert.deepEqual(await f.execute(), { outcome: 'cancelled', delivered: false }); assert.equal(f.calls.sends.length, 0); assert.equal(f.calls.member, 0);
  }
});

test('approval-source revocation and closed or changed source cancel delivery; server outage stays retryable', async () => {
  for (const status of [403, 404, 409]) {
    const f = harness(); f.readError = Object.assign(new Error('Source unavailable'), { response: { status } });
    assert.deepEqual(await f.execute(), { outcome: 'cancelled', delivered: false }); assert.equal(f.calls.sends.length, 0);
  }
  const f = harness(); f.readError = Object.assign(new Error('temporary outage'), { response: { status: 503 } });
  await assert.rejects(f.execute(), /temporary outage/); assert.equal(f.calls.sends.length, 0);
});

test('fresh actor membership and source channel access are required immediately before sending', async () => {
  for (const change of [f => { f.actorAllowed = false; }, f => { f.actorExists = false; }]) {
    const f = harness(); change(f);
    assert.deepEqual(await f.execute(), { outcome: 'cancelled', delivered: false }); assert.equal(f.calls.member, 1); assert.equal(f.calls.sends.length, 0);
  }
});

test('retry reconciles only a bot-authored non-webhook exact marker and never resends', async () => {
  const f = harness();
  f.messages = new Collection([
    ['spoof', { id: 'spoof', author: { id: actorId }, embeds: [{ footer: { text: 'Phản hồi approved-draft' } }] }],
    ['webhook', { id: 'webhook', author: { id: botId }, webhookId: 'webhook', embeds: [{ footer: { text: 'Phản hồi approved-draft' } }] }],
    ['other', { id: 'other', author: { id: botId }, embeds: [{ footer: { text: 'Phản hồi another-draft' } }] }],
    ['correct', { id: '300000000000000011', author: { id: botId }, embeds: [{ footer: { text: 'Phản hồi approved-draft' } }] }],
  ]);
  assert.deepEqual(await f.execute({ attempt: 2 }), { outcome: 'reconciled', delivered: true, discordMessageId: '300000000000000011' });
  assert.equal(f.calls.reads, 0); assert.equal(f.calls.sends.length, 0); assert.equal(f.calls.fetches, 1);
});

test('retry with no trustworthy delivery marker becomes uncertain without another send', async () => {
  const f = harness();
  f.messages = new Collection([['spoof', { id: 'spoof', author: { id: actorId }, embeds: [{ footer: { text: 'Phản hồi approved-draft' } }] }]]);
  assert.deepEqual(await f.execute({ attempt: 2 }), { outcome: 'uncertain', delivered: false });
  assert.equal(f.calls.sends.length, 0); assert.equal(f.calls.reads, 0);
});

let directory, db, acknowledgeAutoAction, enqueueBotAction, leaseBotActions;
const originalDatabase = process.env.DATABASE_URL;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'admin-reply-tests-')); const path = join(directory, 'tests.db');
  const migrations = new URL('../prisma/migrations/', import.meta.url);
  const folders = (await readdir(migrations, { withFileTypes: true })).filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  const sql = await Promise.all(folders.map(entry => readFile(new URL(`${entry.name}/migration.sql`, migrations), 'utf8')));
  let sqlite; try { sqlite = await import('node:sqlite'); } catch { /* Compatibility with Node 18. */ }
  if (sqlite) { const connection = new sqlite.DatabaseSync(path); try { for (const statement of sql) connection.exec(statement); } finally { connection.close(); } }
  else { const result = spawnSync(process.env.PYTHON || 'python3', ['-c', 'import json,sqlite3,sys\np=json.load(sys.stdin)\nc=sqlite3.connect(p["path"])\nfor s in p["sql"]: c.executescript(s)\nc.close()'], { input: JSON.stringify({ path, sql }), encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr); }
  process.env.DATABASE_URL = `file:${path.replaceAll('\\', '/')}`;
  ({ prisma: db } = await import('../src/lib/db.js'));
  ({ acknowledgeAutoAction } = await import('../src/api/controllers/autoActionsController.js'));
  ({ enqueueBotAction, leaseBotActions } = await import('../src/services/botActionOutbox.js'));
  await db.$connect();
});
beforeEach(async () => { await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS reject_admin_reply_audit'); await db.botActionDelivery.deleteMany(); await db.adminAiDraft.deleteMany(); await db.auditLog.deleteMany(); });
after(async () => { await db?.$disconnect(); if (directory) await rm(directory, { recursive: true, force: true }); if (originalDatabase === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = originalDatabase; });
function responseFixture() { return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } }; }
async function queued() {
  await db.adminAiDraft.create({ data: { id: action.draftId, ownerId: actorId, guildId, kind: 'ticket-reply', targetId: action.ticketId, status: 'QUEUED', sourceHash: 'source', payload: 'reviewed reply', expiresAt: new Date(Date.now() + 60_000) } });
  await enqueueBotAction(db, { dedupeKey: 'reply', kind: 'admin-ticket-reply', channelId, payload: { ...action } });
  return (await leaseBotActions({ db, kinds: ['admin-ticket-reply'] }))[0];
}
async function ack(delivery, body) { const res = responseFixture(); await acknowledgeAutoAction({ params: { id: delivery.deliveryId }, body: { success: true, attempt: delivery.attempt, ...body } }, res); return res; }

test('ACK marks SENT only with delivered proof, supported outcome and a Discord message ID', async () => {
  for (const body of [{ outcome: 'uncertain', delivered: false }, { outcome: 'cancelled', delivered: false }, { outcome: 'sent', delivered: false, discordMessageId: '300000000000000020' }, { outcome: 'sent', delivered: true, discordMessageId: 'invalid' }]) {
    await db.botActionDelivery.deleteMany(); await db.adminAiDraft.deleteMany();
    const delivery = await queued(); const res = await ack(delivery, body); assert.equal(res.statusCode, 200);
    const draft = await db.adminAiDraft.findUnique({ where: { id: action.draftId } });
    assert.equal(draft.status, body.outcome === 'cancelled' ? 'CANCELLED' : 'UNCERTAIN'); assert.equal(draft.appliedAt, null);
    assert.equal(JSON.parse(draft.result).sent, false);
  }
});

test('successful SENT ACK is atomic with its outbox and audit; audit failure rolls everything back', async () => {
  const delivery = await queued();
  await db.$executeRawUnsafe("CREATE TRIGGER reject_admin_reply_audit BEFORE INSERT ON AuditLog WHEN NEW.action = 'admin-ai.reply-delivery' BEGIN SELECT RAISE(ABORT, 'audit rejected'); END");
  let res = await ack(delivery, { outcome: 'sent', delivered: true, discordMessageId: '300000000000000020' }); assert.equal(res.statusCode, 500);
  assert.equal((await db.adminAiDraft.findUnique({ where: { id: action.draftId } })).status, 'QUEUED');
  assert.equal((await db.botActionDelivery.findUnique({ where: { id: delivery.deliveryId } })).status, 'processing');
  assert.equal(await db.auditLog.count(), 0);
  await db.$executeRawUnsafe('DROP TRIGGER reject_admin_reply_audit');
  res = await ack(delivery, { outcome: 'sent', delivered: true, discordMessageId: '300000000000000020' }); assert.equal(res.statusCode, 200);
  const draft = await db.adminAiDraft.findUnique({ where: { id: action.draftId } });
  assert.equal(draft.status, 'SENT'); assert.ok(draft.appliedAt); assert.equal(JSON.parse(draft.result).discordMessageId, '300000000000000020');
  assert.equal(await db.auditLog.count(), 1);
  await ack(delivery, { outcome: 'sent', delivered: true, discordMessageId: '300000000000000020' }); assert.equal(await db.auditLog.count(), 1);
});
