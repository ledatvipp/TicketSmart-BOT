import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PrismaClient } from '../src/generated/client/index.js';

describe('Adversarial SQLite Database Integrity & Boundary Constraints (Milestone M1)', () => {
  let tempDir;
  let isolatedDbPath;
  let fullDbPath;
  let isolatedConn;
  let fullConn;
  let prisma;

  before(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'challenger-m1-2-'));
    isolatedDbPath = join(tempDir, 'isolated_migration.db');
    fullDbPath = join(tempDir, 'full_migrations.db');

    // 1. Replay isolated migration 20 only
    const migrationSql = await readFile(
      new URL('../prisma/migrations/20261009170000_meetings_and_changelogs/migration.sql', import.meta.url),
      'utf8'
    );
    isolatedConn = new DatabaseSync(isolatedDbPath);
    isolatedConn.exec('PRAGMA foreign_keys = ON;');
    isolatedConn.exec(migrationSql);

    // 2. Replay all migrations for Prisma Client test
    const { readdir } = await import('node:fs/promises');
    const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
    const entries = (await readdir(migrationsDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));

    fullConn = new DatabaseSync(fullDbPath);
    fullConn.exec('PRAGMA foreign_keys = ON;');
    for (const entry of entries) {
      const sqlPath = new URL(`${entry.name}/migration.sql`, migrationsDir);
      const sql = await readFile(sqlPath, 'utf8');
      fullConn.exec(sql);
    }

    const fullDbUrl = `file:${fullDbPath.replaceAll('\\', '/')}`;
    prisma = new PrismaClient({
      datasources: { db: { url: fullDbUrl } },
    });
    await prisma.$connect();
  });

  after(async () => {
    if (isolatedConn) isolatedConn.close();
    if (fullConn) fullConn.close();
    if (prisma) await prisma.$disconnect();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  test('ADV-M1-01: Isolated migration 20 creates 4 tables with 0 foreign key violations', () => {
    const fkErrors = isolatedConn.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkErrors, [], 'Isolated migration must have 0 FK violations');

    const tables = isolatedConn
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => r.name)
      .sort();

    assert.deepEqual(
      tables,
      ['Changelog', 'ChangelogSchedule', 'Meeting', 'MeetingAttendee'].sort(),
      'Isolated migration must create exactly the 4 expected tables'
    );
  });

  test('ADV-M1-02: Table columns and types match Prisma scalar expectations', () => {
    const getColumns = (conn, table) =>
      conn.prepare(`PRAGMA table_info("${table}")`).all().reduce((acc, col) => {
        acc[col.name] = { type: col.type, notnull: col.notnull, dflt_value: col.dflt_value };
        return acc;
      }, {});

    const meetingCols = getColumns(isolatedConn, 'Meeting');
    assert.equal(meetingCols.status.dflt_value, "'SCHEDULED'");
    assert.equal(meetingCols.defaultPenalty.dflt_value, '100000');
    assert.equal(meetingCols.thirdPenalty.dflt_value, '500000');
    assert.equal(meetingCols.requiredUserIds.dflt_value, "'[]'");
    assert.equal(meetingCols.remindDmSent.dflt_value, 'false');

    const attendeeCols = getColumns(isolatedConn, 'MeetingAttendee');
    assert.equal(attendeeCols.status.dflt_value, "'PENDING'");
    assert.equal(attendeeCols.penaltyAmount.dflt_value, '0');
    assert.equal(attendeeCols.violationCountInMonth.dflt_value, '0');

    const changelogCols = getColumns(isolatedConn, 'Changelog');
    assert.equal(changelogCols.category.dflt_value, "'GENERAL'");
    assert.equal(changelogCols.tags.dflt_value, "'[]'");
    assert.equal(changelogCols.status.dflt_value, "'DRAFT'");
    assert.equal(changelogCols.aiRefined.dflt_value, 'false');

    const scheduleCols = getColumns(isolatedConn, 'ChangelogSchedule');
    assert.equal(scheduleCols.id.dflt_value, "'global'");
    assert.equal(scheduleCols.enabled.dflt_value, 'true');
    assert.equal(scheduleCols.intervalDays.dflt_value, '3');
  });

  test('ADV-M1-03: Default values are properly applied on raw SQLite INSERT without defaults specified', () => {
    isolatedConn.prepare(`
      INSERT INTO "Meeting" (id, title, scheduledAt, voiceUrl, creatorId, creatorName, updatedAt)
      VALUES ('meet_default_test', 'Cuộc họp test mặc định', '2026-10-15T10:00:00Z', 'https://discord.gg/voice1', 'user_1', 'Admin', '2026-10-09T00:00:00Z')
    `).run();

    const meeting = isolatedConn.prepare('SELECT * FROM "Meeting" WHERE id = ?').get('meet_default_test');
    assert.equal(meeting.status, 'SCHEDULED');
    assert.equal(meeting.defaultPenalty, 100000);
    assert.equal(meeting.thirdPenalty, 500000);
    assert.equal(meeting.requiredUserIds, '[]');
    assert.equal(meeting.remindDmSent, 0); // SQLite boolean false is 0
    assert.ok(meeting.createdAt, 'createdAt must have default timestamp');

    isolatedConn.prepare(`
      INSERT INTO "MeetingAttendee" (id, meetingId, discordId, updatedAt)
      VALUES ('att_default_test', 'meet_default_test', 'user_100', '2026-10-09T00:00:00Z')
    `).run();

    const attendee = isolatedConn.prepare('SELECT * FROM "MeetingAttendee" WHERE id = ?').get('att_default_test');
    assert.equal(attendee.status, 'PENDING');
    assert.equal(attendee.penaltyAmount, 0);
    assert.equal(attendee.violationCountInMonth, 0);
    assert.equal(attendee.excuseReason, null);
    assert.equal(attendee.checkedInAt, null);

    isolatedConn.prepare(`
      INSERT INTO "ChangelogSchedule" (updatedAt)
      VALUES ('2026-10-09T00:00:00Z')
    `).run();

    const schedule = isolatedConn.prepare('SELECT * FROM "ChangelogSchedule" WHERE id = ?').get('global');
    assert.ok(schedule, 'ChangelogSchedule with id global must exist');
    assert.equal(schedule.enabled, 1); // SQLite boolean true is 1
    assert.equal(schedule.intervalDays, 3);
  });

  test('ADV-M1-04: Foreign key constraint enforcement rejects orphan attendee', () => {
    assert.throws(
      () => {
        isolatedConn.prepare(`
          INSERT INTO "MeetingAttendee" (id, meetingId, discordId, updatedAt)
          VALUES ('att_orphan', 'non_existent_meeting', 'user_orphan', '2026-10-09T00:00:00Z')
        `).run();
      },
      /FOREIGN KEY constraint failed/i,
      'Inserting attendee with non-existent meetingId must fail foreign key check'
    );
  });

  test('ADV-M1-05: ON DELETE CASCADE removes child attendees when Meeting is deleted', () => {
    isolatedConn.prepare(`
      INSERT INTO "Meeting" (id, title, scheduledAt, voiceUrl, creatorId, creatorName, updatedAt)
      VALUES ('meet_cascade_del', 'Meeting to delete', '2026-10-20T10:00:00Z', 'https://voice', 'user_1', 'Admin', '2026-10-09T00:00:00Z')
    `).run();

    isolatedConn.prepare(`
      INSERT INTO "MeetingAttendee" (id, meetingId, discordId, updatedAt)
      VALUES ('att_cascade_1', 'meet_cascade_del', 'u1', '2026-10-09T00:00:00Z'),
             ('att_cascade_2', 'meet_cascade_del', 'u2', '2026-10-09T00:00:00Z')
    `).run();

    let attendees = isolatedConn.prepare('SELECT COUNT(*) as cnt FROM "MeetingAttendee" WHERE meetingId = ?').get('meet_cascade_del');
    assert.equal(attendees.cnt, 2);

    // Delete meeting
    isolatedConn.prepare('DELETE FROM "Meeting" WHERE id = ?').run('meet_cascade_del');

    attendees = isolatedConn.prepare('SELECT COUNT(*) as cnt FROM "MeetingAttendee" WHERE meetingId = ?').get('meet_cascade_del');
    assert.equal(attendees.cnt, 0, 'Attendees must be cascade deleted with parent Meeting');
  });

  test('ADV-M1-06: ON UPDATE CASCADE propagates Meeting id changes to MeetingAttendee', () => {
    isolatedConn.prepare(`
      INSERT INTO "Meeting" (id, title, scheduledAt, voiceUrl, creatorId, creatorName, updatedAt)
      VALUES ('meet_cascade_upd_old', 'Meeting to update id', '2026-10-20T10:00:00Z', 'https://voice', 'user_1', 'Admin', '2026-10-09T00:00:00Z')
    `).run();

    isolatedConn.prepare(`
      INSERT INTO "MeetingAttendee" (id, meetingId, discordId, updatedAt)
      VALUES ('att_cascade_upd', 'meet_cascade_upd_old', 'u_upd', '2026-10-09T00:00:00Z')
    `).run();

    isolatedConn.prepare('UPDATE "Meeting" SET id = ? WHERE id = ?').run('meet_cascade_upd_new', 'meet_cascade_upd_old');

    const attendee = isolatedConn.prepare('SELECT * FROM "MeetingAttendee" WHERE id = ?').get('att_cascade_upd');
    assert.equal(attendee.meetingId, 'meet_cascade_upd_new', 'Attendee meetingId must update via CASCADE');
  });

  test('ADV-M1-07: Unique constraint [meetingId, discordId] prevents duplicate attendee registrations', () => {
    assert.throws(
      () => {
        isolatedConn.prepare(`
          INSERT INTO "MeetingAttendee" (id, meetingId, discordId, updatedAt)
          VALUES ('att_dup_2', 'meet_default_test', 'user_100', '2026-10-09T00:00:00Z')
        `).run();
      },
      /UNIQUE constraint failed/i,
      'Duplicate (meetingId, discordId) must be rejected'
    );
  });

  test('ADV-M1-08: NOT NULL constraints prevent inserting NULL on mandatory fields', () => {
    // Meeting mandatory fields: title, scheduledAt, voiceUrl, creatorId, creatorName, updatedAt
    assert.throws(
      () => {
        isolatedConn.prepare(`
          INSERT INTO "Meeting" (id, title, scheduledAt, voiceUrl, creatorId, creatorName, updatedAt)
          VALUES ('fail_title', NULL, '2026-10-15T10:00:00Z', 'https://voice', 'u1', 'Name', '2026-10-09T00:00:00Z')
        `).run();
      },
      /NOT NULL constraint failed: Meeting\.title/i
    );

    assert.throws(
      () => {
        isolatedConn.prepare(`
          INSERT INTO "Meeting" (id, title, scheduledAt, voiceUrl, creatorId, creatorName, updatedAt, requiredUserIds)
          VALUES ('fail_req_ids', 'Title', '2026-10-15T10:00:00Z', 'https://voice', 'u1', 'Name', '2026-10-09T00:00:00Z', NULL)
        `).run();
      },
      /NOT NULL constraint failed: Meeting\.requiredUserIds/i,
      'requiredUserIds cannot be NULL (must be at least "[]")'
    );
  });

  test('ADV-M1-09: Nullable fields safely accept NULL values and can be updated back to NULL', () => {
    isolatedConn.prepare(`
      INSERT INTO "Meeting" (
        id, title, description, scheduledAt, attendanceDeadline, voiceUrl,
        voiceChannelId, announcementChannelId, remindMessageId, checkinMessageId,
        aiSummary, notes, creatorId, creatorName, updatedAt
      ) VALUES (
        'meet_null_test', 'Null fields test', NULL, '2026-10-25T10:00:00Z', NULL,
        'https://voice', NULL, NULL, NULL, NULL, NULL, NULL, 'c1', 'Creator', '2026-10-09T00:00:00Z'
      )
    `).run();

    const m = isolatedConn.prepare('SELECT * FROM "Meeting" WHERE id = ?').get('meet_null_test');
    assert.equal(m.description, null);
    assert.equal(m.attendanceDeadline, null);
    assert.equal(m.voiceChannelId, null);
    assert.equal(m.announcementChannelId, null);
    assert.equal(m.remindMessageId, null);
    assert.equal(m.checkinMessageId, null);
    assert.equal(m.aiSummary, null);
    assert.equal(m.notes, null);

    // Update nullable field to string, then back to null
    isolatedConn.prepare('UPDATE "Meeting" SET aiSummary = ? WHERE id = ?').run('Summary text', 'meet_null_test');
    let updated = isolatedConn.prepare('SELECT aiSummary FROM "Meeting" WHERE id = ?').get('meet_null_test');
    assert.equal(updated.aiSummary, 'Summary text');

    isolatedConn.prepare('UPDATE "Meeting" SET aiSummary = NULL WHERE id = ?').run('meet_null_test');
    updated = isolatedConn.prepare('SELECT aiSummary FROM "Meeting" WHERE id = ?').get('meet_null_test');
    assert.equal(updated.aiSummary, null);
  });

  test('ADV-M1-10: Boundary & Stress test for requiredUserIds JSON parsing with large datasets', () => {
    // Generate 1,000 realistic Discord snowflakes
    const largeUserList = Array.from({ length: 1000 }, (_, i) => `10000000000000${String(i).padStart(4, '0')}`);
    const jsonStr = JSON.stringify(largeUserList);

    isolatedConn.prepare(`
      INSERT INTO "Meeting" (id, title, scheduledAt, voiceUrl, requiredUserIds, creatorId, creatorName, updatedAt)
      VALUES ('meet_stress_json', 'Stress JSON test', '2026-10-30T10:00:00Z', 'https://voice', ?, 'c1', 'Creator', '2026-10-09T00:00:00Z')
    `).run(jsonStr);

    const m = isolatedConn.prepare('SELECT requiredUserIds FROM "Meeting" WHERE id = ?').get('meet_stress_json');
    assert.ok(m.requiredUserIds.length > 20000, 'JSON string length should exceed 20KB');

    const parsed = JSON.parse(m.requiredUserIds);
    assert.equal(Array.isArray(parsed), true);
    assert.equal(parsed.length, 1000);
    assert.equal(parsed[0], '100000000000000000');
    assert.equal(parsed[999], '100000000000000999');
  });

  test('ADV-M1-11: Prisma Client E2E CRUD, relation nesting, and penalty defaults across models', async () => {
    // 1. Create Meeting with default penalties
    const meeting = await prisma.meeting.create({
      data: {
        title: 'Prisma Integration Meeting',
        scheduledAt: new Date('2026-10-25T14:00:00Z'),
        voiceUrl: 'https://discord.gg/prisma-room',
        creatorId: 'admin_123',
        creatorName: 'AdminUser',
        requiredUserIds: JSON.stringify(['987654321', '123456789']),
      },
    });

    assert.equal(meeting.status, 'SCHEDULED');
    assert.equal(meeting.defaultPenalty, 100000);
    assert.equal(meeting.thirdPenalty, 500000);
    assert.equal(meeting.remindDmSent, false);

    // 2. Create attendees with relations
    const attendee = await prisma.meetingAttendee.create({
      data: {
        meetingId: meeting.id,
        discordId: '987654321',
        discordName: 'DevUser',
      },
    });

    assert.equal(attendee.status, 'PENDING');
    assert.equal(attendee.penaltyAmount, 0);
    assert.equal(attendee.violationCountInMonth, 0);

    // 3. Query relation
    const meetingWithAttendees = await prisma.meeting.findUnique({
      where: { id: meeting.id },
      include: { attendees: true },
    });
    assert.equal(meetingWithAttendees.attendees.length, 1);
    assert.equal(meetingWithAttendees.attendees[0].discordId, '987654321');

    // 4. Update attendee status and penalty
    const updatedAttendee = await prisma.meetingAttendee.update({
      where: { meetingId_discordId: { meetingId: meeting.id, discordId: '987654321' } },
      data: {
        status: 'ABSENT',
        penaltyAmount: meeting.defaultPenalty,
        penaltyReason: 'Vắng không phép lần 1',
        violationCountInMonth: 1,
      },
    });
    assert.equal(updatedAttendee.status, 'ABSENT');
    assert.equal(updatedAttendee.penaltyAmount, 100000);
    assert.equal(updatedAttendee.violationCountInMonth, 1);

    // 5. Test Changelog model
    const changelog = await prisma.changelog.create({
      data: {
        version: 'v7.4.0',
        title: 'Meeting System Release',
        category: 'FEATURE',
        content: '## Features\n- Added meeting system\n- Added automated changelogs',
        authorId: 'admin_123',
        authorName: 'AdminUser',
      },
    });
    assert.equal(changelog.status, 'DRAFT');
    assert.equal(changelog.tags, '[]');
    assert.equal(changelog.aiRefined, false);

    // 6. Test ChangelogSchedule model
    const schedule = await prisma.changelogSchedule.upsert({
      where: { id: 'global' },
      create: { channelId: 'admin_channel_123' },
      update: { channelId: 'admin_channel_123' },
    });
    assert.equal(schedule.id, 'global');
    assert.equal(schedule.enabled, true);
    assert.equal(schedule.intervalDays, 3);
  });
});
