import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { PrismaClient } from '../src/generated/client/index.js';
import { normalizeModerationConfig } from '../src/moderation/config.js';
import { MODERATION_KINDS, TICKET_KINDS, contentHash } from '../src/moderation/policy.js';
import { persistAutomaticCase, cleanupModeration } from '../src/services/moderation-service.js';
import { leaseBotActions, acknowledgeBotAction, enqueueBotAction } from '../src/services/botActionOutbox.js';
let directory; let db;
const guildId = '100000000000000001'; const channelId = '100000000000000002'; const userId = '100000000000000003';
const start = Date.UTC(2026, 9, 7);
const config = normalizeModerationConfig({ enabled: true, autoTimeoutSpam: true, channelIds: [channelId] });
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'moderation-tests-')); const path = join(directory, 'moderation.db');
  const migrationDir = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationDir, { withFileTypes: true })).filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  const sql = await Promise.all(entries.map((e) => readFile(new URL(`${e.name}/migration.sql`, migrationDir), 'utf8')));
  let sqlite; try { sqlite = await import('node:sqlite'); } catch { /* Node 18 fallback matches other delivery tests. */ }
  if (sqlite) { const connection = new sqlite.DatabaseSync(path); try { for (const statement of sql) connection.exec(statement); } finally { connection.close(); } }
  else { const result = spawnSync(process.env.PYTHON || 'python3', ['-c', 'import json,sqlite3,sys\np=json.load(sys.stdin)\nc=sqlite3.connect(p["path"])\nfor s in p["sql"]: c.executescript(s)\nc.close()'], { input: JSON.stringify({ path, sql }), encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr); }
  db = new PrismaClient({ datasources: { db: { url: `file:${path.replaceAll('\\', '/')}` } } }); await db.$connect();
});
beforeEach(async () => { await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS reject_moderation_delivery'); await db.botActionDelivery.deleteMany(); await db.moderationCase.deleteMany(); });
after(async () => { await db?.$disconnect(); if (directory) await rm(directory, { recursive: true, force: true }); });
async function incident(sequence, now, overrides = {}) {
  const ids = Array.from({ length: 5 }, (_, i) => String(100000000000000100n + BigInt(sequence * 10 + i)));
  return persistAutomaticCase({ guildId, channelId, userId, messageId: ids.at(-1), decision: { confirmed: true, category: 'spam', confidence: 0.98, messageIds: ids, reason: 'Spam tương tự' }, evidence: ids.map((messageId) => ({ messageId, channelId, content: 'lặp lại', contentHash: contentHash('lặp lại'), at: now })), config, now, ...overrides }, db);
}
test('A continuously renewed burst merges despite crossing fixed minute boundaries and does not earn timeout', async () => {
  const first = await incident(1, start);
  await db.moderationCase.update({ where: { id: first.id }, data: { reminderDeliveredAt: new Date(start + 1000) } });
  for (let i = 2; i <= 9; i++) assert.equal((await incident(i, start + (i - 1) * 30_000)).id, first.id);
  assert.equal(await db.moderationCase.count(), 1);
  assert.equal(await db.botActionDelivery.count({ where: { kind: 'moderation-remind' } }), 1);
  assert.equal(await db.botActionDelivery.count({ where: { kind: 'moderation-timeout' } }), 0);
});
test('Only third distinct spam with a prior successful reminder creates an absolute five-minute timeout', async () => {
  const first = await incident(1, start); await db.moderationCase.update({ where: { id: first.id }, data: { reminderDeliveredAt: new Date(start + 1000) } });
  await incident(2, start + 61_000); const third = await incident(3, start + 122_000);
  const deliveries = await db.botActionDelivery.findMany({ where: { kind: 'moderation-timeout' } }); assert.equal(deliveries.length, 1);
  assert.equal(new Date(JSON.parse(deliveries[0].payload).timeoutUntil).getTime(), start + 422_000);
  assert.equal((await db.moderationCase.findUnique({ where: { id: third.id } })).timeoutUntil.getTime(), start + 422_000);
  assert.equal(await db.botActionDelivery.count({ where: { kind: { in: ['moderation-kick', 'moderation-ban'] } } }), 0);
});
test('Three distinct spam without delivery proof cannot timeout', async () => { for (let i = 0; i < 3; i++) await incident(i + 1, start + i * 61_000); assert.equal(await db.botActionDelivery.count({ where: { kind: 'moderation-timeout' } }), 0); });
test('Transactional failure of a deletion queue rolls back its case', async () => {
  await db.$executeRawUnsafe("CREATE TRIGGER reject_moderation_delivery BEFORE INSERT ON BotActionDelivery WHEN NEW.kind = 'moderation-delete' BEGIN SELECT RAISE(ABORT, 'delivery rejected'); END");
  await assert.rejects(incident(1, start)); assert.equal(await db.moderationCase.count(), 0); assert.equal(await db.botActionDelivery.count(), 0);
});
test('Independent leases never steal ticket actions and stale ACK cannot complete a new attempt', async () => {
  await enqueueBotAction(db, { dedupeKey: 'ticket', kind: 'sla-breach', channelId }); await incident(1, start);
  const mod = await leaseBotActions({ kinds: MODERATION_KINDS, db }); assert.ok(mod.length); assert.ok(mod.every((a) => a.kind.startsWith('moderation-')));
  const ticket = await leaseBotActions({ kinds: TICKET_KINDS, db }); assert.equal(ticket.length, 1); assert.equal(ticket[0].kind, 'sla-breach');
  assert.equal((await acknowledgeBotAction(mod[0].deliveryId, { success: true, attempt: mod[0].attempt + 1, kinds: MODERATION_KINDS, db })).status, 'stale_attempt');
  assert.equal((await acknowledgeBotAction(ticket[0].deliveryId, { success: true, attempt: ticket[0].attempt, kinds: MODERATION_KINDS, db })).status, 'not_found');
  assert.equal((await acknowledgeBotAction(mod[0].deliveryId, { success: true, attempt: mod[0].attempt, kinds: MODERATION_KINDS, db })).status, 'ok');
});
test('Evidence/outbox retention redacts only moderation and preserves ticket deliveries', async () => {
  const old = Date.now() - 40 * 86400_000; await incident(1, old);
  await enqueueBotAction(db, { dedupeKey: 'ticket', kind: 'sla-breach', channelId, payload: { ticketSecret: 'ticket-only' } });
  await db.botActionDelivery.updateMany({ where: { kind: { startsWith: 'moderation-' } }, data: { createdAt: new Date(old) } });
  await cleanupModeration(db);
  const row = await db.moderationCase.findFirst();
  const metadata = JSON.parse(row.evidence);
  assert.ok(metadata.length > 0);
  assert.ok(metadata.every(source => source.channelId === channelId && source.messageId));
  assert.ok(metadata.every(source => !Object.hasOwn(source, 'content') && !Object.hasOwn(source, 'contentHash')));
  assert.equal(row.reason, '');
  const mod = await db.botActionDelivery.findFirst({ where: { kind: { startsWith: 'moderation-' } } }); assert.equal(mod.payload, '{}');
  assert.equal((await db.botActionDelivery.findUnique({ where: { dedupeKey: 'ticket' } })).payload, '{"ticketSecret":"ticket-only"}');
});
test('ACK and its case state changes roll back together if the audit/case transaction fails', async () => {
  const row = await incident(1, start); const leased = await leaseBotActions({ kinds: MODERATION_KINDS, db });
  const reminder = leased.find((a) => a.kind === 'moderation-remind');
  await assert.rejects(acknowledgeBotAction(reminder.deliveryId, { success: true, attempt: reminder.attempt, kinds: MODERATION_KINDS, db, onDelivered: async (tx) => { await tx.moderationCase.update({ where: { id: row.id }, data: { reminderDeliveredAt: new Date() } }); throw new Error('audit failure'); } }));
  assert.equal((await db.botActionDelivery.findUnique({ where: { id: reminder.deliveryId } })).status, 'processing');
  assert.equal((await db.moderationCase.findUnique({ where: { id: row.id } })).reminderDeliveredAt, null);
});
