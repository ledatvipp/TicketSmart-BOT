import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { PrismaClient } from '../src/generated/client/index.js';
import { closeTicketRecord } from '../src/services/ticketService.js';
import { captureResolvedTicketLearning } from '../src/smartlearn/resolvedTicketLearning.js';
import { SMARTLEARN_TICKET_EXTRACT_KIND, runTicketLearningOnce, startTicketLearningWorker, stopTicketLearningWorker } from '../src/smartlearn/ticket-learning-worker.js';
import { enqueueBotAction, leaseBotActions } from '../src/services/botActionOutbox.js';
import { MODERATION_KINDS, TICKET_KINDS } from '../src/moderation/policy.js';

let directory; let db; let sequence = 0;
const guildId = process.env.GUILD_ID || '100000000000000001';
const channelId = '100000000000000002';
const creatorId = '100000000000000003';
const helperId = '100000000000000004';
const actor = { discordId: helperId, username: 'Helper' };

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ticket-learning-tests-'));
  const path = join(directory, 'learning.db');
  const migrationDir = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationDir, { withFileTypes: true })).filter(e => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  const sql = await Promise.all(entries.map(e => readFile(new URL(`${e.name}/migration.sql`, migrationDir), 'utf8')));
  let sqlite; try { sqlite = await import('node:sqlite'); } catch { /* Node 18 also supported. */ }
  if (sqlite) {
    const connection = new sqlite.DatabaseSync(path);
    try { for (const statement of sql) connection.exec(statement); } finally { connection.close(); }
  } else {
    const result = spawnSync(process.env.PYTHON || 'python3', ['-c', 'import json,sqlite3,sys\np=json.load(sys.stdin)\nc=sqlite3.connect(p["path"])\nfor s in p["sql"]: c.executescript(s)\nc.close()'], { input: JSON.stringify({ path, sql }), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  db = new PrismaClient({ datasources: { db: { url: `file:${path.replaceAll('\\', '/')}` } } });
  await db.$connect();
});
beforeEach(async () => {
  await stopTicketLearningWorker();
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS reject_ticket_learning_delivery');
  await db.botActionDelivery.deleteMany();
  await db.knowledgeReview.deleteMany();
  await db.knowledgeCandidate.deleteMany();
  await db.ticket.deleteMany();
  await db.staff.deleteMany();
  await db.guildConfig.deleteMany();
  await db.guildConfig.create({ data: { guildId, smartLearnEnabled: true, smartLearnFromResolvedTickets: true } });
  await db.staff.create({ data: { discordId: helperId, username: 'Helper', role: 'MOD' } });
});
after(async () => {
  await stopTicketLearningWorker();
  await db?.$disconnect();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function ticketWithResolution() {
  sequence++;
  return db.ticket.create({ data: {
    ticketNum: sequence, type: 'Support', creatorId, creatorName: 'Player', status: 'open', channelId,
    messages: { create: [
      { discordMessageId: String(100000000000001000n + BigInt(sequence * 2)), authorId: creatorId, authorName: 'Player', content: 'Làm sao dùng lệnh spawn? password: hunter2 email: player@example.com', timestamp: new Date(1000) },
      { discordMessageId: String(100000000000001001n + BigInt(sequence * 2)), authorId: helperId, authorName: 'Helper', content: 'Bạn dùng /spawn để trở về điểm xuất phát. token: secret-value', timestamp: new Date(2000) },
    ] },
  } });
}
const close = ticket => closeTicketRecord({ selector: { id: ticket.id }, actor, db, guildId });
function discordFixture({ deleted = true, forbidden = false, absentMember = false } = {}) {
  return async path => {
    if (path === `/guilds/${guildId}`) return { id: guildId, owner_id: creatorId };
    if (path === `/guilds/${guildId}/roles`) return [{ id: guildId, permissions: '66560' }];
    if (path === `/guilds/${guildId}/members/${helperId}`) {
      if (absentMember) throw new Error('Unknown member');
      return { user: { id: helperId }, roles: [] };
    }
    if (path === `/channels/${channelId}`) {
      if (forbidden) { const error = new Error('Missing access'); error.code = 50001; throw error; }
      if (deleted) { const error = new Error('Unknown channel'); error.code = 10003; throw error; }
      return { id: channelId, guild_id: guildId, type: 0, permission_overwrites: [] };
    }
    throw new Error(`Unexpected fixture read: ${path}`);
  };
}
function captureFixture(options = {}) {
  return (client, ticketId, context) => captureResolvedTicketLearning(client, ticketId, { ...context, read: discordFixture(options) });
}

test('closing commits immediately with only durable IDs, never invoking the provider', async () => {
  const ticket = await ticketWithResolution();
  const fetchBefore = globalThis.fetch; let calls = 0;
  globalThis.fetch = () => { calls++; throw new Error('Provider must not run during close'); };
  try {
    const result = await close(ticket);
    assert.equal(result.status, 'ok');
    assert.equal(result.ticket.status, 'closed');
    assert.deepEqual(result.learning, { queued: true });
    assert.equal(calls, 0);
    const delivery = await db.botActionDelivery.findFirst();
    assert.equal(delivery.kind, SMARTLEARN_TICKET_EXTRACT_KIND);
    assert.deepEqual(JSON.parse(delivery.payload), { guildId, ticketId: ticket.id });
    assert.equal(delivery.status, 'pending');
    assert.equal((await close(ticket)).status, 'invalid_state');
    assert.equal(await db.botActionDelivery.count(), 1);
  } finally { globalThis.fetch = fetchBefore; }
});

test('failure to enqueue rolls back closure and leaves the ticket open', async () => {
  const ticket = await ticketWithResolution();
  await db.$executeRawUnsafe(`CREATE TRIGGER reject_ticket_learning_delivery BEFORE INSERT ON BotActionDelivery WHEN NEW.kind = '${SMARTLEARN_TICKET_EXTRACT_KIND}' BEGIN SELECT RAISE(ABORT, 'delivery rejected'); END`);
  await assert.rejects(close(ticket));
  assert.equal((await db.ticket.findUnique({ where: { id: ticket.id } })).status, 'open');
  assert.equal(await db.botActionDelivery.count(), 0);
});

test('disabled resolved-ticket learning closes without queuing work', async () => {
  await db.guildConfig.update({ where: { guildId }, data: { smartLearnFromResolvedTickets: false } });
  assert.equal((await close(await ticketWithResolution())).status, 'ok');
  assert.equal(await db.botActionDelivery.count(), 0);
});

test('three independent consumers lease disjoint action kinds', async () => {
  await close(await ticketWithResolution());
  await enqueueBotAction(db, { dedupeKey: 'ticket', kind: 'sla-breach', channelId });
  await enqueueBotAction(db, { dedupeKey: 'moderation', kind: 'moderation-remind', channelId });
  const learning = await leaseBotActions({ db, kinds: [SMARTLEARN_TICKET_EXTRACT_KIND], limit: 1 });
  const tickets = await leaseBotActions({ db, kinds: TICKET_KINDS });
  const moderation = await leaseBotActions({ db, kinds: MODERATION_KINDS });
  assert.deepEqual(learning.map(row => row.kind), [SMARTLEARN_TICKET_EXTRACT_KIND]);
  assert.deepEqual(tickets.map(row => row.kind), ['sla-breach']);
  assert.deepEqual(moderation.map(row => row.kind), ['moderation-remind']);
});

test('recovered stale job creates one pending private candidate with deterministic redaction and zero provider calls', async () => {
  await close(await ticketWithResolution());
  const [lostLease] = await leaseBotActions({ db, kinds: [SMARTLEARN_TICKET_EXTRACT_KIND] });
  await db.botActionDelivery.update({ where: { id: lostLease.deliveryId }, data: { lockedAt: new Date(0) } });
  let providerCalls = 0;
  const capture = (client, ticketId, context) => captureResolvedTicketLearning(client, ticketId, { ...context, read: discordFixture(), complete: async () => { providerCalls++; throw new Error('No model calls allowed'); } });
  assert.equal((await runTicketLearningOnce({ db, capture })).status, 'ok');
  const row = await db.knowledgeCandidate.findFirst();
  assert.equal(row.status, 'PENDING');
  assert.equal(row.sourceType, 'TICKET_RESOLUTION');
  assert.doesNotMatch(JSON.stringify(row), /hunter2|player@example\.com|secret-value/);
  assert.equal(JSON.parse(row.sourceExamples)[0].visibility, 'PRIVATE');
  assert.equal(JSON.parse(row.sourceExamples)[0].requiresPublicationConfirmation, true);
  assert.equal((await db.botActionDelivery.findFirst()).attempts, 2);
  assert.equal(await runTicketLearningOnce({ db, capture }), null);
  assert.equal(providerCalls, 0);
  assert.equal(await db.knowledgeArticle.count(), 0);
});

test('source extraction failure retries without leaking details and succeeds after lease recovery', async () => {
  await close(await ticketWithResolution());
  assert.equal((await runTicketLearningOnce({ db, capture: async () => { throw new Error('Source token=do-not-store'); } })).status, 'retry');
  const delivery = await db.botActionDelivery.findFirst();
  assert.equal(delivery.lastError, 'extraction_unavailable');
  assert.equal(await db.knowledgeCandidate.count(), 0);
  await db.botActionDelivery.update({ where: { id: delivery.id }, data: { nextAttemptAt: new Date(0) } });
  assert.equal((await runTicketLearningOnce({ db, capture: captureFixture() })).status, 'ok');
  assert.equal(await db.knowledgeCandidate.count(), 1);
});

test('candidate creation followed by a lost ACK merges the same pending proposal on recovery', async () => {
  const ticket = await ticketWithResolution();
  await close(ticket);
  const [lease] = await leaseBotActions({ db, kinds: [SMARTLEARN_TICKET_EXTRACT_KIND] });
  const capture = captureFixture();
  await capture(db, ticket.id, { guildId });
  const before = await db.knowledgeCandidate.findFirst();
  await db.botActionDelivery.update({ where: { id: lease.deliveryId }, data: { lockedAt: new Date(0) } });
  assert.equal((await runTicketLearningOnce({ db, capture })).status, 'ok');
  assert.equal(await db.knowledgeCandidate.count(), 1);
  const after = await db.knowledgeCandidate.findFirst();
  assert.equal(after.id, before.id);
  assert.equal(after.status, 'PENDING');
  assert.equal(await db.knowledgeArticle.count(), 0);
});

test('repeated extraction failure reaches the existing outbox maximum instead of retrying forever', async () => {
  await close(await ticketWithResolution());
  const capture = async () => { throw new Error('source unavailable'); };
  const configured = Number(process.env.BOT_ACTION_MAX_ATTEMPTS || 6);
  const attempts = Number.isFinite(configured) ? Math.max(1, Math.min(20, configured)) : 6;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const result = await runTicketLearningOnce({ db, capture });
    assert.equal(result.status, attempt === attempts ? 'dead' : 'retry');
    if (attempt < attempts) await db.botActionDelivery.updateMany({ data: { nextAttemptAt: new Date(0) } });
  }
  assert.equal(await runTicketLearningOnce({ db, capture }), null);
  assert.equal(await db.knowledgeCandidate.count(), 0);
});

test('empty verified resolutions and newly disabled learning terminate without candidates', async () => {
  const unresolved = await ticketWithResolution();
  await db.message.updateMany({ where: { ticketId: unresolved.id, authorId: helperId }, data: { content: 'ok' } });
  await close(unresolved);
  assert.equal((await runTicketLearningOnce({ db, capture: captureFixture() })).status, 'ok');
  await close(await ticketWithResolution());
  await db.guildConfig.update({ where: { guildId }, data: { smartLearnEnabled: false } });
  assert.equal((await runTicketLearningOnce({ db, capture: captureFixture({ complete: async () => { throw new Error('must not run'); } }) })).status, 'ok');
  assert.equal(await db.knowledgeCandidate.count(), 0);
});

test('revoked option access is excluded before deterministic extraction; vanished member and forbidden channels retry', async () => {
  await close(await ticketWithResolution());
  let providerCalls = 0;
  const complete = async () => { providerCalls++; throw new Error('must not run'); };
  await db.staff.update({ where: { discordId: helperId }, data: { allowedOptions: '!none' } });
  assert.equal((await runTicketLearningOnce({ db, capture: captureFixture({ complete }) })).status, 'ok');
  await db.staff.update({ where: { discordId: helperId }, data: { allowedOptions: '' } });
  await close(await ticketWithResolution());
  assert.equal((await runTicketLearningOnce({ db, capture: captureFixture({ complete, absentMember: true }) })).status, 'retry');
  await close(await ticketWithResolution());
  assert.equal((await runTicketLearningOnce({ db, capture: captureFixture({ complete, forbidden: true }) })).status, 'retry');
  assert.equal(providerCalls, 0);
});

test('worker shutdown waits for its one active capture and never overlaps it', async () => {
  await close(await ticketWithResolution());
  await close(await ticketWithResolution());
  let release; let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  let calls = 0;
  startTicketLearningWorker({ db, pollIntervalMs: 1000, capture: async () => { calls++; entered(); await blocked; return { skipped: true, reason: 'no_verified_resolution' }; } });
  await started;
  let stopped = false;
  const stop = stopTicketLearningWorker().then(() => { stopped = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, false);
  release(); await stop;
  assert.equal(calls, 1);
  assert.equal(await db.botActionDelivery.count({ where: { status: 'pending' } }), 1);
});

test('lease heartbeat renews only the current learning attempt and stops before ACK', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  await close(await ticketWithResolution());
  let release; let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const processing = runTicketLearningOnce({ db, capture: async () => { entered(); await blocked; return { skipped: true, reason: 'no_verified_resolution' }; } });
  await started;
  const delivery = await db.botActionDelivery.findFirst();
  await db.botActionDelivery.update({ where: { id: delivery.id }, data: { lockedAt: new Date(0) } });
  t.mock.timers.tick(10_000);
  const deadline = Date.now() + 2000;
  let renewed;
  do {
    renewed = (await db.botActionDelivery.findFirst()).lockedAt.getTime() > 0;
    if (!renewed) await new Promise(resolve => setImmediate(resolve));
  } while (!renewed && Date.now() < deadline);
  assert.ok(renewed);
  await db.botActionDelivery.update({ where: { id: delivery.id }, data: { attempts: 2, lockedAt: new Date(0) } });
  t.mock.timers.tick(10_000);
  assert.equal((await db.botActionDelivery.findFirst()).lockedAt.getTime(), 0);
  release();
  assert.equal((await processing).status, 'stale_attempt');
  t.mock.timers.tick(10_000);
  assert.equal((await db.botActionDelivery.findFirst()).lockedAt.getTime(), 0);
});

test('helper permissions and disabled flags changed during ACL verification are rechecked before persistence', async () => {
  const captureAfterChange = change => {
    let changed = false;
    const access = async (client, candidate, authorId, options) => {
      const { currentReviewerAccess } = await import('../src/smartlearn/review-access.js');
      const result = await currentReviewerAccess(client, candidate, authorId, options);
      if (!changed) { changed = true; await change(); }
      return result;
    };
    return (client, ticketId, context) => captureResolvedTicketLearning(client, ticketId, { ...context, read: discordFixture(), access });
  };
  await close(await ticketWithResolution());
  assert.equal((await runTicketLearningOnce({ db, capture: captureAfterChange(() => db.staff.update({ where: { discordId: helperId }, data: { allowedOptions: '!none' } })) })).status, 'ok');
  assert.equal(await db.knowledgeCandidate.count(), 0);
  await db.staff.update({ where: { discordId: helperId }, data: { allowedOptions: '' } });
  await close(await ticketWithResolution());
  assert.equal((await runTicketLearningOnce({ db, capture: captureAfterChange(() => db.guildConfig.update({ where: { guildId }, data: { smartLearnFromResolvedTickets: false } })) })).status, 'ok');
  assert.equal(await db.knowledgeCandidate.count(), 0);
});

test('fresh Discord permissions exclude a helper whose native source access was revoked', async () => {
  const ticket = await ticketWithResolution();
  await close(ticket);
  let memberReads = 0;
  const source = discordFixture({ deleted: false });
  const read = async path => {
    if (path.includes('/members/')) memberReads++;
    const row = await source(path);
    if (path === `/channels/${channelId}` && memberReads > 1) return { ...row, permission_overwrites: [{ id: guildId, type: 0, deny: '66560', allow: '0' }] };
    return row;
  };
  const result = await captureResolvedTicketLearning(db, ticket.id, { guildId, read });
  assert.equal(result.reason, 'no_verified_resolution');
  assert.equal(memberReads, 2);
  assert.equal(await db.knowledgeCandidate.count(), 0);
});
