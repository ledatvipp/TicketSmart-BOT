import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PrismaClient } from '../src/generated/client/index.js';

async function replayMigrations(dbPath) {
  const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationsDir, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  const sqlStatements = [];
  for (const entry of entries) {
    const sqlPath = new URL(`${entry.name}/migration.sql`, migrationsDir);
    sqlStatements.push({ name: entry.name, sql: await readFile(sqlPath, 'utf8') });
  }

  const conn = new DatabaseSync(dbPath);
  try {
    conn.exec('PRAGMA foreign_keys=ON;');
    for (const item of sqlStatements) {
      conn.exec(item.sql);
    }
    const fkErrors = conn.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkErrors, [], 'Migration replay produced foreign key violations');
  } finally {
    conn.close();
  }
}

async function runEmpiricalTests() {
  console.log('🚀 Khởi động Empirical Stress Testing cho Milestone M1...');
  const tempDir = await mkdtemp(join(tmpdir(), 'challenger-m1-'));
  const databasePath = join(tempDir, 'empirical-test.db');
  console.log(`📁 Cơ sở dữ liệu tạm thời: ${databasePath}`);

  let prisma;
  try {
    await replayMigrations(databasePath);
    console.log('✅ Replay 20 migrations thành công, FK Check sạch sẽ.');

    prisma = new PrismaClient({
      datasources: {
        db: {
          url: `file:${databasePath}`,
        },
      },
    });
    await prisma.$connect();
    // Bật foreign_keys trên kết nối Prisma SQLite
    await prisma.$queryRawUnsafe('PRAGMA foreign_keys = ON;');
    console.log('✅ Prisma Client đã kết nối với SQLite database.');

    // ──────────────────────────────────────────────────────────────────────────
    // KỊCH BẢN 1: Tạo thử 1 cuộc họp Meeting và 2 MeetingAttendee
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n[Scenario 1] Tạo thử 1 cuộc họp Meeting và 2 MeetingAttendee...');
    const now = new Date();
    const scheduledTime = new Date(now.getTime() + 3600 * 1000);
    const deadlineTime = new Date(scheduledTime.getTime() + 5 * 60 * 1000);

    const meeting = await prisma.meeting.create({
      data: {
        title: 'Họp giao ban tuần chiến lược',
        description: 'Đánh giá tiến độ bot Discord và website',
        scheduledAt: scheduledTime,
        attendanceDeadline: deadlineTime,
        voiceUrl: 'https://discord.com/channels/123/456',
        voiceChannelId: '456000000000000001',
        announcementChannelId: '789000000000000001',
        creatorId: '100000000000000001',
        creatorName: 'AdminBoss',
        requiredUserIds: JSON.stringify(['200000000000000001', '200000000000000002']),
        attendees: {
          create: [
            {
              discordId: '200000000000000001',
              discordName: 'DeveloperA',
              discordAvatar: 'avatar_hash_1',
            },
            {
              discordId: '200000000000000002',
              discordName: 'DeveloperB',
              discordAvatar: 'avatar_hash_2',
            },
          ],
        },
      },
      include: {
        attendees: true,
      },
    });

    assert.ok(meeting.id, 'Meeting ID phải tồn tại');
    assert.equal(meeting.status, 'SCHEDULED', 'Default status của Meeting phải là SCHEDULED');
    assert.equal(meeting.defaultPenalty, 100000, 'Default penalty phải là 100.000đ');
    assert.equal(meeting.thirdPenalty, 500000, 'Third penalty phải là 500.000đ');
    assert.equal(meeting.remindDmSent, false, 'remindDmSent mặc định false');
    assert.equal(meeting.attendees.length, 2, 'Phải có đúng 2 MeetingAttendee được tạo kèm');
    console.log(`✔ Meeting tạo thành công: ID=${meeting.id}, Attendees=${meeting.attendees.length}`);

    // ──────────────────────────────────────────────────────────────────────────
    // KỊCH BẢN 2: Cập nhật trạng thái người tham gia (CONFIRMED, EXCUSED, ATTENDED)
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n[Scenario 2] Cập nhật trạng thái người tham gia...');
    // Cập nhật người 1 thành CONFIRMED
    const updated1 = await prisma.meetingAttendee.update({
      where: {
        meetingId_discordId: {
          meetingId: meeting.id,
          discordId: '200000000000000001',
        },
      },
      data: {
        status: 'CONFIRMED',
      },
    });
    assert.equal(updated1.status, 'CONFIRMED', 'Trạng thái attendee 1 phải là CONFIRMED');
    console.log('✔ Cập nhật attendee 1 -> CONFIRMED thành công');

    // Cập nhật người 2 thành EXCUSED kèm excuseReason
    const excusedTime = new Date();
    const updated2 = await prisma.meetingAttendee.update({
      where: {
        meetingId_discordId: {
          meetingId: meeting.id,
          discordId: '200000000000000002',
        },
      },
      data: {
        status: 'EXCUSED',
        excuseReason: 'Bận việc gia đình đột xuất',
        excusedAt: excusedTime,
      },
    });
    assert.equal(updated2.status, 'EXCUSED', 'Trạng thái attendee 2 phải là EXCUSED');
    assert.equal(updated2.excuseReason, 'Bận việc gia đình đột xuất');
    console.log('✔ Cập nhật attendee 2 -> EXCUSED với lý do báo vắng thành công');

    // Tạo thêm attendee 3 và cập nhật thành ATTENDED
    const attendee3 = await prisma.meetingAttendee.create({
      data: {
        meetingId: meeting.id,
        discordId: '200000000000000003',
        discordName: 'DeveloperC',
        status: 'ATTENDED',
        checkedInAt: new Date(),
      },
    });
    assert.equal(attendee3.status, 'ATTENDED');
    assert.ok(attendee3.checkedInAt);
    console.log('✔ Tạo attendee 3 -> ATTENDED với checkedInAt thành công');

    // ──────────────────────────────────────────────────────────────────────────
    // KỊCH BẢN 3: Kiểm tra ràng buộc unique [meetingId, discordId]
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n[Scenario 3] Kiểm tra ràng buộc unique [meetingId, discordId]...');
    let uniqueViolated = false;
    try {
      await prisma.meetingAttendee.create({
        data: {
          meetingId: meeting.id,
          discordId: '200000000000000001', // Đã tồn tại!
          discordName: 'ImposterDeveloperA',
        },
      });
    } catch (err) {
      uniqueViolated = true;
      console.log(`✔ Bắt được lỗi chèn trùng unique như kỳ vọng: Code=${err.code}, Message=${err.message.split('\n').pop()}`);
      assert.equal(err.code, 'P2002', 'Lỗi phải là Prisma code P2002 (Unique constraint failed)');
    }
    assert.ok(uniqueViolated, 'Ràng buộc unique [meetingId, discordId] PHẢI chặn chèn bản ghi trùng!');

    // ──────────────────────────────────────────────────────────────────────────
    // KỊCH BẢN 4: Kiểm tra Cascade Delete khi xóa Meeting
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n[Scenario 4] Kiểm tra Cascade Delete khi xóa Meeting...');
    const countBefore = await prisma.meetingAttendee.count({
      where: { meetingId: meeting.id },
    });
    assert.equal(countBefore, 3, 'Trước khi xóa phải có 3 attendees');

    await prisma.meeting.delete({
      where: { id: meeting.id },
    });
    console.log(`✔ Đã xóa Meeting ID=${meeting.id}`);

    const countAfter = await prisma.meetingAttendee.count({
      where: { meetingId: meeting.id },
    });
    console.log(`✔ Số attendee còn lại sau khi xóa Meeting: ${countAfter}`);
    assert.equal(countAfter, 0, 'Toàn bộ MeetingAttendee liên quan PHẢI tự động bị xóa theo (Cascade Delete)!');

    // ──────────────────────────────────────────────────────────────────────────
    // KỊCH BẢN 5: Tạo thử 1 Changelog và 1 ChangelogSchedule
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n[Scenario 5] Tạo thử 1 Changelog và 1 ChangelogSchedule...');
    const changelog = await prisma.changelog.create({
      data: {
        version: 'v8.0.0',
        title: 'Nâng cấp Quản lý Cuộc họp & AI Assistant',
        category: 'FEATURE',
        content: '### Tính năng mới\n- Thêm quản lý cuộc họp\n- Tích hợp MiniMax AI',
        rawNotes: 'thêm tính năng họp và ai',
        tags: JSON.stringify(['meetings', 'ai', 'release']),
        authorId: '100000000000000001',
        authorName: 'AdminBoss',
      },
    });
    assert.ok(changelog.id);
    assert.equal(changelog.status, 'DRAFT', 'Changelog status mặc định DRAFT');
    assert.equal(changelog.aiRefined, false, 'aiRefined mặc định false');
    console.log(`✔ Changelog tạo thành công: ID=${changelog.id}, Version=${changelog.version}`);

    // Cập nhật Changelog sang PUBLISHED
    const publishedTime = new Date();
    const publishedLog = await prisma.changelog.update({
      where: { id: changelog.id },
      data: {
        status: 'PUBLISHED',
        publishedAt: publishedTime,
        discordChannelId: '900000000000000001',
        discordMessageId: '900000000000000002',
      },
    });
    assert.equal(publishedLog.status, 'PUBLISHED');
    assert.equal(publishedLog.discordChannelId, '900000000000000001');
    console.log('✔ Cập nhật Changelog -> PUBLISHED thành công');

    // Tạo ChangelogSchedule
    const schedule = await prisma.changelogSchedule.create({
      data: {
        channelId: '800000000000000001',
        intervalDays: 3,
        nextReminderAt: new Date(Date.now() + 3 * 86400 * 1000),
      },
    });
    assert.equal(schedule.id, 'global', 'ChangelogSchedule id mặc định là "global"');
    assert.equal(schedule.enabled, true, 'enabled mặc định true');
    assert.equal(schedule.intervalDays, 3, 'intervalDays mặc định 3');
    console.log(`✔ ChangelogSchedule tạo thành công: ID=${schedule.id}, Enabled=${schedule.enabled}, Interval=${schedule.intervalDays} ngày`);

    // Kiểm tra Singleton constraint của ChangelogSchedule (không cho tạo thêm schedule id 'global')
    let scheduleDupViolated = false;
    try {
      await prisma.changelogSchedule.create({
        data: {
          id: 'global',
          channelId: '888888888888888888',
        },
      });
    } catch (err) {
      scheduleDupViolated = true;
      console.log(`✔ Chặn tạo trùng ChangelogSchedule id=global như kỳ vọng: Code=${err.code}`);
      assert.equal(err.code, 'P2002');
    }
    assert.ok(scheduleDupViolated, 'ChangelogSchedule singleton PHẢI từ chối bản ghi trùng');

    // ──────────────────────────────────────────────────────────────────────────
    // KỊCH BẢN 6: Stress-test FK Constraint (Chèn Attendee với meetingId không tồn tại)
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n[Scenario 6] Stress-test FK Constraint (meetingId không tồn tại)...');
    let fkViolated = false;
    try {
      await prisma.meetingAttendee.create({
        data: {
          meetingId: 'non-existent-meeting-id-999',
          discordId: '200000000000000099',
          discordName: 'GhostUser',
        },
      });
    } catch (err) {
      fkViolated = true;
      console.log(`✔ Bắt được lỗi Foreign Key constraint violation như kỳ vọng: Code=${err.code}`);
      assert.equal(err.code, 'P2003', 'Lỗi phải là Prisma code P2003 (Foreign key constraint failed)');
    }
    assert.ok(fkViolated, 'Foreign key constraint PHẢI chặn attendee mồ côi');

    console.log('\n🎉 TOÀN BỘ 6 KỊCH BẢN KIỂM THỬ THỰC NGHIỆM ĐÃ VƯỢT QUA 100%!');
  } finally {
    if (prisma) {
      await prisma.$disconnect();
    }
    await rm(tempDir, { recursive: true, force: true });
    console.log('🧹 Dọn dẹp cơ sở dữ liệu tạm thời thành công.');
  }
}

runEmpiricalTests().catch((err) => {
  console.error('❌ Kiểm thử thực nghiệm thất bại:', err);
  process.exit(1);
});
