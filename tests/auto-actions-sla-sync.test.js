import test, { before, beforeEach, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildStaffReplyLookupWhere } from '../src/services/autoActionPolicy.js';

let tempDir;
let db;
let runAutoActions;
const originalDatabaseUrl = process.env.DATABASE_URL;

function responseFixture() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

describe('AutoActions SLA Staff Reply Lookup & Delivery Reconciliation', () => {
  before(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'auto-actions-sla-sync-'));
    const dbPath = join(tempDir, 'tests.db');
    const migrationsUrl = new URL('../prisma/migrations/', import.meta.url);
    const folders = (await readdir(migrationsUrl, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));
    const sqlStatements = await Promise.all(
      folders.map((entry) => readFile(new URL(`${entry.name}/migration.sql`, migrationsUrl), 'utf8')),
    );

    let sqlite;
    try {
      sqlite = await import('node:sqlite');
    } catch {
      // Node 18 fallback
    }
    if (sqlite) {
      const connection = new sqlite.DatabaseSync(dbPath);
      try {
        for (const statement of sqlStatements) connection.exec(statement);
      } finally {
        connection.close();
      }
    } else {
      const result = spawnSync(
        process.env.PYTHON || 'python3',
        ['-c', 'import json,sqlite3,sys\np=json.load(sys.stdin)\nc=sqlite3.connect(p["path"])\nfor s in p["sql"]: c.executescript(s)\nc.close()'],
        { input: JSON.stringify({ path: dbPath, sql: sqlStatements }), encoding: 'utf8' },
      );
      assert.equal(result.status, 0, result.stderr);
    }

    process.env.DATABASE_URL = `file:${dbPath.replaceAll('\\', '/')}`;
    ({ prisma: db } = await import('../src/lib/db.js'));
    ({ runAutoActions } = await import('../src/api/controllers/autoActionsController.js'));
    await db.$connect();
  });

  beforeEach(async () => {
    await db.botActionDelivery.deleteMany();
    await db.auditLog.deleteMany();
    await db.message.deleteMany();
    await db.ticket.deleteMany();
    await db.staff.deleteMany();
    await db.guildConfig.deleteMany();
  });

  after(async () => {
    await db?.$disconnect();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  test('buildStaffReplyLookupWhere excludes creatorId and non-staff watchers without referencing invalid isStaff field', () => {
    const staffIds = new Set(['900000000000000001']);
    const whereWithGuestWatcher = buildStaffReplyLookupWhere(
      {
        id: 'ticket-1',
        creatorId: '757748633444548659',
        watchers: '800000000000000002, 900000000000000001',
      },
      staffIds,
    );
    assert.deepEqual(whereWithGuestWatcher, {
      ticketId: 'ticket-1',
      isBot: false,
      isInternal: false,
      authorId: { notIn: ['757748633444548659', '800000000000000002'] },
    });
    assert.equal('isStaff' in whereWithGuestWatcher, false);

    const whereOnlyCreator = buildStaffReplyLookupWhere(
      { id: 'ticket-2', creatorId: '757748633444548659', watchers: '' },
      staffIds,
    );
    assert.deepEqual(whereOnlyCreator, {
      ticketId: 'ticket-2',
      isBot: false,
      isInternal: false,
      authorId: { not: '757748633444548659' },
    });
  });

  test('runAutoActions succeeds without PrismaClientValidationError for unanswered open ticket (no HTTP 500)', async () => {
    await db.guildConfig.create({
      data: { guildId: '300000000000000099', slaNormalMinutes: 240, slaResolutionMinutes: 1440 },
    });
    await db.ticket.create({
      data: {
        id: 'cmpmp0orr000j7s2otvsucob8',
        ticketNum: 101,
        type: 'Hỗ trợ',
        creatorId: '757748633444548659',
        creatorName: 'PlayerOne',
        status: 'open',
        channelId: '400000000000000101',
        openedAt: new Date(Date.now() - 5 * 60_000),
        workflowStatus: 'waiting_staff',
      },
    });

    const res = responseFixture();
    await runAutoActions({}, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body?.success, true);
    assert.ok(Array.isArray(res.body?.data?.actions));

    const ticket = await db.ticket.findUnique({ where: { id: 'cmpmp0orr000j7s2otvsucob8' } });
    assert.equal(ticket.firstResponseAt, null);
  });

  test('ignores creator, guest watcher, bot, and internal messages when detecting firstResponseAt', async () => {
    await db.guildConfig.create({
      data: { guildId: '300000000000000099', slaNormalMinutes: 240, slaResolutionMinutes: 1440 },
    });
    const openedAt = new Date(Date.now() - 10 * 60_000);
    await db.ticket.create({
      data: {
        id: 'ticket-non-staff',
        ticketNum: 102,
        type: 'Hỗ trợ',
        creatorId: '757748633444548659',
        creatorName: 'PlayerOne',
        watchers: '800000000000000002',
        status: 'open',
        channelId: '400000000000000102',
        openedAt,
        workflowStatus: 'waiting_staff',
      },
    });

    await db.message.createMany({
      data: [
        {
          ticketId: 'ticket-non-staff',
          authorId: '757748633444548659',
          authorName: 'PlayerOne',
          isBot: false,
          isInternal: false,
          content: 'Tin nhắn từ người tạo ticket',
          timestamp: new Date(openedAt.getTime() + 60_000),
        },
        {
          ticketId: 'ticket-non-staff',
          authorId: '800000000000000002',
          authorName: 'GuestFriend',
          isBot: false,
          isInternal: false,
          content: 'Bạn cùng chơi được mời vào xem ticket',
          timestamp: new Date(openedAt.getTime() + 120_000),
        },
        {
          ticketId: 'ticket-non-staff',
          authorId: '999000000000000001',
          authorName: 'TicketBot',
          isBot: true,
          isInternal: false,
          content: 'Chào bạn!',
          timestamp: new Date(openedAt.getTime() + 150_000),
        },
        {
          ticketId: 'ticket-non-staff',
          authorId: '900000000000000001',
          authorName: 'AdminUser',
          isBot: false,
          isInternal: true,
          content: 'Ghi chú nội bộ chưa gửi khách',
          timestamp: new Date(openedAt.getTime() + 180_000),
        },
      ],
    });

    const res = responseFixture();
    await runAutoActions({}, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body?.success, true);

    const updated = await db.ticket.findUnique({ where: { id: 'ticket-non-staff' } });
    assert.equal(updated.firstResponseAt, null);
    assert.equal(updated.workflowStatus, 'waiting_staff');
  });

  test('syncs firstResponseAt, lastStaffMessageAt, workflowStatus and prevents false SLA breach on Staff reply (even if Staff is listed in watchers)', async () => {
    await db.guildConfig.create({
      data: {
        guildId: '300000000000000099',
        slaNormalMinutes: 15,
        slaResolutionMinutes: 30,
      },
    });
    const staffDiscordId = '900000000000000001';
    await db.staff.create({
      data: { discordId: staffDiscordId, username: 'AdminHelper', role: 'ADMIN' },
    });

    const openedAt = new Date(Date.now() - 120 * 60_000);
    const replyAt = new Date(openedAt.getTime() + 5 * 60_000);

    await db.ticket.create({
      data: {
        id: 'ticket-staff-replied',
        ticketNum: 103,
        type: 'Hỗ trợ',
        creatorId: '757748633444548659',
        creatorName: 'PlayerOne',
        watchers: `${staffDiscordId},800000000000000002`,
        status: 'open',
        channelId: '400000000000000103',
        openedAt,
        workflowStatus: 'waiting_staff',
      },
    });

    await db.message.create({
      data: {
        ticketId: 'ticket-staff-replied',
        authorId: staffDiscordId,
        authorName: 'AdminHelper',
        isBot: false,
        isInternal: false,
        content: 'Mình đã kiểm tra và hỗ trợ bạn xong nhé!',
        timestamp: replyAt,
      },
    });

    const res = responseFixture();
    await runAutoActions({}, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body?.success, true);

    const updated = await db.ticket.findUnique({ where: { id: 'ticket-staff-replied' } });
    assert.equal(updated.firstResponseAt?.getTime(), replyAt.getTime());
    assert.equal(updated.lastStaffMessageAt?.getTime(), replyAt.getTime());
    assert.equal(updated.workflowStatus, 'waiting_user');
    assert.equal(updated.slaBreachedAt, null);

    const breachDeliveries = await db.botActionDelivery.findMany({
      where: { ticketId: 'ticket-staff-replied', kind: 'sla-breach' },
    });
    assert.equal(breachDeliveries.length, 0);
  });

  test('botActionDelivery.updateMany uses valid schema fields (status=delivered, deliveredAt, lockedAt=null)', async () => {
    await db.botActionDelivery.create({
      data: {
        dedupeKey: 'sla-response-breach:ticket-done',
        kind: 'sla-breach',
        ticketId: 'ticket-done',
        channelId: '400000000000000104',
        status: 'processing',
        lockedAt: new Date(),
      },
    });

    const completedTime = new Date();
    const result = await db.botActionDelivery.updateMany({
      where: {
        kind: { in: ['sla-breach', 'auto-escalate'] },
        status: { in: ['pending', 'retry', 'processing'] },
        ticketId: { in: ['ticket-done'] },
      },
      data: { status: 'delivered', deliveredAt: completedTime, lockedAt: null },
    });

    assert.equal(result.count, 1);
    const row = await db.botActionDelivery.findUnique({
      where: { dedupeKey: 'sla-response-breach:ticket-done' },
    });
    assert.equal(row.status, 'delivered');
    assert.equal(row.lockedAt, null);
    assert.equal(row.deliveredAt?.getTime(), completedTime.getTime());
  });
});
