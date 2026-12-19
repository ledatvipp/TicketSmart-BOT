// Kiểm thử Auto Cleanup kênh ticket đã đóng: migration/backfill, hàng đợi idempotent và guard thời hạn.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HOUR = 60 * 60_000;
let tempDir;
let db;
let cleanup;
let sequence = 0;

async function replayMigrations(dbPath, { stopBefore } = {}) {
  const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationsDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter((entry) => !stopBefore || entry.name < stopBefore);
  const { DatabaseSync } = await import('node:sqlite');
  const connection = new DatabaseSync(dbPath);
  try {
    connection.exec('PRAGMA foreign_keys=ON');
    for (const entry of entries) connection.exec(await readFile(new URL(`${entry.name}/migration.sql`, migrationsDir), 'utf8'));
    return connection;
  } catch (error) {
    connection.close();
    throw error;
  }
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'closed-cleanup-'));
  const databasePath = join(tempDir, 'cleanup.db');
  (await replayMigrations(databasePath)).close();
  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.NODE_ENV = 'test';
  ({ prisma: db } = await import('../src/lib/db.js'));
  await db.$connect();
  cleanup = await import('../src/services/closedTicketCleanup.js');
});

after(async () => {
  await db?.$disconnect();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

async function makeTicket({ status = 'closed', closedHoursAgo = 100, channelId, queued = null } = {}) {
  sequence += 1;
  return db.ticket.create({
    data: {
      ticketNum: 9000 + sequence,
      type: 'support',
      creatorId: '500000000000000001',
      creatorName: 'Tester',
      status,
      channelId: channelId === undefined ? `5100000000000000${String(sequence).padStart(2, '0')}` : channelId,
      closedAt: status === 'closed' ? new Date(Date.now() - closedHoursAgo * HOUR) : null,
      channelCleanupQueuedAt: queued,
    },
  });
}

test('normalizeRetentionHours ép về 0–720 giờ', () => {
  assert.equal(cleanup.normalizeRetentionHours(undefined), 0);
  assert.equal(cleanup.normalizeRetentionHours('abc'), 0);
  assert.equal(cleanup.normalizeRetentionHours(-5), 0);
  assert.equal(cleanup.normalizeRetentionHours(48.9), 48);
  assert.equal(cleanup.normalizeRetentionHours(99999), 720);
});

test('retention = 0 không xếp lịch xóa kênh nào', async () => {
  const ticket = await makeTicket({ closedHoursAgo: 1000 });
  assert.equal(await cleanup.enqueueClosedTicketCleanups({ retentionHours: 0 }), 0);
  assert.equal(await db.botActionDelivery.count({ where: { kind: 'delete-channel' } }), 0);
  // Dọn khỏi hàng đợi để các test sau độc lập.
  await db.ticket.update({ where: { id: ticket.id }, data: { channelCleanupQueuedAt: new Date() } });
});

test('chỉ xếp lịch ticket đã đóng, quá hạn, còn kênh và chưa xếp lịch; chạy lại không trùng', async () => {
  const due = await makeTicket({ closedHoursAgo: 100 });
  const fresh = await makeTicket({ closedHoursAgo: 1 });
  const open = await makeTicket({ status: 'open' });
  const noChannel = await makeTicket({ closedHoursAgo: 100, channelId: null });
  const alreadyQueued = await makeTicket({ closedHoursAgo: 100, queued: new Date() });

  const first = await cleanup.enqueueClosedTicketCleanups({ retentionHours: 24 });
  assert.equal(first, 1);
  const again = await cleanup.enqueueClosedTicketCleanups({ retentionHours: 24 });
  assert.equal(again, 0, 'idempotent');

  const deliveries = await db.botActionDelivery.findMany({ where: { kind: 'delete-channel' } });
  const mine = deliveries.filter((row) => row.dedupeKey === `closed-cleanup:${due.id}`);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].channelId, due.channelId);
  assert.equal(JSON.parse(mine[0].payload).requireClosedTicket, true);
  for (const ticket of [fresh, open, noChannel, alreadyQueued]) {
    assert.equal(deliveries.some((row) => row.dedupeKey === `closed-cleanup:${ticket.id}`), false);
  }
  assert.ok((await db.ticket.findUnique({ where: { id: due.id } })).channelCleanupQueuedAt);
  assert.equal((await db.ticket.findUnique({ where: { id: fresh.id } })).channelCleanupQueuedAt, null);
});

test('giới hạn batch mỗi lần chạy và xử lý phần còn lại ở lần sau', async () => {
  await db.ticket.updateMany({ where: { status: 'closed' }, data: { channelCleanupQueuedAt: new Date() } });
  for (let i = 0; i < 3; i += 1) await makeTicket({ closedHoursAgo: 200 });
  assert.equal(await cleanup.enqueueClosedTicketCleanups({ retentionHours: 24, limit: 2 }), 2);
  assert.equal(await cleanup.enqueueClosedTicketCleanups({ retentionHours: 24, limit: 2 }), 1);
  assert.equal(await cleanup.enqueueClosedTicketCleanups({ retentionHours: 24, limit: 2 }), 0);
});

test('migration backfill: ticket đã đóng trước nâng cấp không bị dọn hàng loạt', async () => {
  const path = join(tempDir, 'backfill.db');
  const old = await replayMigrations(path, { stopBefore: '20261011150000_server_ip_closed_cleanup' });
  old.exec(`INSERT INTO Ticket (id, ticketNum, type, creatorId, creatorName, status, channelId, openedAt, closedAt, priority, messageCount)
            VALUES ('legacy1', 1, 'support', '1', 'u', 'closed', '777', 0, 0, 'normal', 0),
                   ('legacy2', 2, 'support', '1', 'u', 'open', '778', 0, NULL, 'normal', 0)`);
  const migration = await readFile(new URL('../prisma/migrations/20261011150000_server_ip_closed_cleanup/migration.sql', import.meta.url), 'utf8');
  old.exec(migration);
  const rows = old.prepare('SELECT id, channelCleanupQueuedAt AS q FROM Ticket ORDER BY id').all();
  old.close();
  assert.notEqual(rows.find((row) => row.id === 'legacy1').q, null, 'ticket đã đóng được đánh dấu xử lý');
  assert.equal(rows.find((row) => row.id === 'legacy2').q, null);
});
