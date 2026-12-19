import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const botSecret = 'voice-e2e-bot-secret';
let tempDir;
let db;
let server;
let baseUrl;

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'meeting-voice-api-'));
  const dbPath = join(tempDir, 'voice-api.db');

  // Replay toàn bộ các migration TRỪ migration cuối cùng để kiểm chứng initDb() tự vá cột & bảng mới trên DB cũ!
  const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationsDir, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && e.name !== '20261111180000_meeting_voice_secretary')
    .sort((a, b) => a.name.localeCompare(b.name));

  const { DatabaseSync } = await import('node:sqlite');
  const conn = new DatabaseSync(dbPath);
  try {
    conn.exec('PRAGMA foreign_keys=ON');
    for (const entry of entries) {
      conn.exec(await readFile(new URL(`${entry.name}/migration.sql`, migrationsDir), 'utf8'));
    }
  } finally {
    conn.close();
  }

  process.env.DATABASE_URL = `file:${dbPath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'voice-e2e-jwt-test-secret-32-chars-long';
  process.env.BOT_API_SECRET = botSecret;
  process.env.BOT_API_ALLOWED_IPS = '';
  process.env.NODE_ENV = 'test';
  process.env.OPENROUTER_API_KEY = '';

  const { prisma, initDb } = await import('../src/lib/db.js');
  db = prisma;
  await initDb(); // Xác minh initDb() tự động ALTER TABLE Meeting & CREATE TABLE MeetingTranscriptSegment thành công!

  const { default: meetingsRouter } = await import('../src/api/routes/meetings.js');
  const app = express();
  app.use(express.json());
  app.use('/api/meetings', meetingsRouter);
  app.use((err, req, res, next) => {
    res.status(err.status || err.statusCode || 500).json({ success: false, message: err.message });
  });

  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.$disconnect();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

test('TC-API-VOICE-01: Chu trình hoàn chỉnh Bulk Checkin -> RECORDING giữ IN_PROGRESS lúc G+5p -> Lưu lời thoại -> Xuất Biên Bản AI', async () => {
  const botHeaders = { 'Content-Type': 'application/json', 'X-Bot-Secret': botSecret };

  // 1. Tạo cuộc họp từ Bot (chỉ truyền voiceChannelId -> tự sinh voiceUrl chuẩn)
  const createRes = await fetch(`${baseUrl}/api/meetings`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({
      title: 'Họp Thư Ký AI Thực Chiến',
      scheduledAt: new Date().toISOString(),
      voiceChannelId: '1390328557040828570',
      guildId: '1390328557040828569',
      recordVoice: true,
      requiredUserIds: ['1001', '1002'],
      creatorId: '1001',
      creatorName: 'Owner',
    }),
  });
  const createJson = await createRes.json();
  assert.equal(createRes.status, 201, JSON.stringify(createJson));
  const created = createJson.data;
  assert.equal(created.voiceUrl, 'https://discord.com/channels/1390328557040828569/1390328557040828570');
  assert.equal(created.recordVoice, true);

  // 2. Mở giờ G: Quét tự động checkin-bulk người đang ở sẵn trong phòng (1001) + Bật trạng thái RECORDING
  const bulkRes = await fetch(`${baseUrl}/api/meetings/bot/checkin-bulk`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({
      meetingId: created.id,
      members: [
        { discordId: '1001', discordName: 'Owner' },
        { discordId: '9999', discordName: 'KhachLa' }, // Không thuộc requiredUserIds -> tự động bỏ qua
      ],
    }),
  });
  const bulkJson = await bulkRes.json();
  assert.equal(bulkJson.data.checkedInCount, 1);

  await fetch(`${baseUrl}/api/meetings/bot/recording-state`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({
      meetingId: created.id,
      recordingStatus: 'RECORDING',
      startedAt: new Date().toISOString(),
    }),
  });

  // 3. Qua G + 5 phút: finalize-penalties phạt 1002 (ABSENT) nhưng PHẢI GIỮ status = 'IN_PROGRESS' vì đang RECORDING!
  const finRes = await fetch(`${baseUrl}/api/meetings/bot/finalize-penalties`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({ meetingId: created.id }),
  });
  const finJson = await finRes.json();
  assert.equal(finJson.data.penalizedCount, 1);
  assert.equal(finJson.data.meeting.penaltiesFinalized, true);
  assert.equal(finJson.data.meeting.status, 'IN_PROGRESS', 'Phải giữ IN_PROGRESS trong khi Thư ký AI đang thu âm Voice');

  // 4. Lưu 2 lượt phát biểu vào bảng MeetingTranscriptSegment
  const segRes = await fetch(`${baseUrl}/api/meetings/bot/transcript-segment`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({
      meetingId: created.id,
      discordId: '1001',
      discordName: 'Owner',
      content: 'Tối nay mình nâng cấp RAM cho cụm Skyblock lên 32GB.',
      startedAt: '2026-11-11T14:05:10.000Z',
      durationMs: 3400,
    }),
  });
  assert.equal(segRes.status, 201);

  // 5. Kết thúc cuộc họp -> complete-session chuyển COMPLETED, trả về aiSummary + transcriptDocument
  const compRes = await fetch(`${baseUrl}/api/meetings/bot/complete-session`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({ meetingId: created.id }),
  });
  const compJson = await compRes.json();
  assert.equal(compRes.status, 200, JSON.stringify(compJson));
  assert.equal(compJson.data.meeting.status, 'COMPLETED');
  assert.equal(compJson.data.meeting.recordingStatus, 'COMPLETED');
  assert.equal(compJson.data.segmentsCount, 1);
  assert.ok(compJson.data.transcriptDocument.includes('[21:05:10] Owner: Tối nay mình nâng cấp RAM cho cụm Skyblock lên 32GB.'));
  assert.ok(compJson.data.aiSummary.includes('Họp Thư Ký AI Thực Chiến'));

  // 6. GET /api/meetings/:id trả về đầy đủ transcriptSegments có speakerName chuẩn
  const detailRes = await fetch(`${baseUrl}/api/meetings/${created.id}`, { headers: botHeaders });
  const detailJson = await detailRes.json();
  assert.equal(detailJson.data.transcriptSegments.length, 1);
  assert.equal(detailJson.data.transcriptSegments[0].speakerName, 'Owner');
});


test('TC-API-VOICE-02: Hỗ trợ end-session (STOP_REQUESTED & đóng trực tiếp), cancel (xóa phạt) và upsert attendee + reset phạt', async () => {
  const botHeaders = { 'Content-Type': 'application/json', 'X-Bot-Secret': botSecret };

  // 1. Tạo cuộc họp đang RECORDING -> gọi POST /end-session -> chuyển STOP_REQUESTED (awaitingBotFinalize: true)
  const createRecRes = await fetch(`${baseUrl}/api/meetings`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({
      title: 'Họp End Session Remote',
      scheduledAt: new Date().toISOString(),
      voiceChannelId: '1390328557040829001',
      guildId: '1390328557040828569',
      recordVoice: true,
      requiredUserIds: ['2001'],
      creatorId: '2001',
      creatorName: 'Lead',
    }),
  });
  const recMeeting = (await createRecRes.json()).data;

  // Test PATCH attendee upsert cho thành viên chưa nằm trong danh sách gốc + reset phạt khi chuyển sang ATTENDED
  const absentUpsertRes = await fetch(`${baseUrl}/api/meetings/${recMeeting.id}/attendees/2999`, {
    method: 'PATCH',
    headers: botHeaders,
    body: JSON.stringify({
      discordName: 'ModBoSung',
      status: 'ABSENT',
      penaltyAmount: 100000,
      note: 'Tạm đánh vắng',
    }),
  });
  assert.equal(absentUpsertRes.status, 200);
  const absentData = (await absentUpsertRes.json()).data;
  assert.equal(absentData.penaltyAmount, 100000);

  const attendedResetRes = await fetch(`${baseUrl}/api/meetings/${recMeeting.id}/attendees/2999`, {
    method: 'PATCH',
    headers: botHeaders,
    body: JSON.stringify({
      status: 'ATTENDED',
      note: 'Đã bổ sung có mặt',
    }),
  });
  assert.equal(attendedResetRes.status, 200);
  const resetData = (await attendedResetRes.json()).data;
  assert.equal(resetData.status, 'ATTENDED');
  assert.equal(resetData.penaltyAmount, 0, 'Chuyển sang ATTENDED phải tự động xóa tiền phạt về 0');

  await fetch(`${baseUrl}/api/meetings/bot/recording-state`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({
      meetingId: recMeeting.id,
      recordingStatus: 'RECORDING',
      startedAt: new Date().toISOString(),
    }),
  });

  const stopReqRes = await fetch(`${baseUrl}/api/meetings/${recMeeting.id}/end-session`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({}),
  });
  const stopReqJson = await stopReqRes.json();
  assert.equal(stopReqRes.status, 200, JSON.stringify(stopReqJson));
  assert.equal(stopReqJson.data.awaitingBotFinalize, true);
  assert.equal(stopReqJson.data.meeting.recordingStatus, 'STOP_REQUESTED');

  // 2. Tạo cuộc họp không RECORDING -> gọi POST /end-session -> chốt COMPLETED ngay
  const createIdleRes = await fetch(`${baseUrl}/api/meetings`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({
      title: 'Họp End Trực Tiếp',
      scheduledAt: new Date().toISOString(),
      voiceChannelId: '1390328557040829002',
      guildId: '1390328557040828569',
      recordVoice: false,
      requiredUserIds: ['2002'],
      creatorId: '2001',
      creatorName: 'Lead',
    }),
  });
  const idleMeeting = (await createIdleRes.json()).data;

  const directEndRes = await fetch(`${baseUrl}/api/meetings/${idleMeeting.id}/end-session`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({}),
  });
  const directEndJson = await directEndRes.json();
  assert.equal(directEndRes.status, 200, JSON.stringify(directEndJson));
  assert.equal(directEndJson.data.awaitingBotFinalize, false);
  assert.equal(directEndJson.data.meeting.status, 'COMPLETED');
  assert.ok(directEndJson.data.aiSummary.includes('Họp End Trực Tiếp'));

  // 3. Tạo cuộc họp có người bị phạt rồi gọi POST /cancel -> CANCELLED + toàn bộ penaltyAmount = 0
  const createCancelRes = await fetch(`${baseUrl}/api/meetings`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({
      title: 'Họp Cần Hủy',
      scheduledAt: new Date().toISOString(),
      voiceChannelId: '1390328557040829003',
      guildId: '1390328557040828569',
      recordVoice: true,
      requiredUserIds: ['2003'],
      creatorId: '2001',
      creatorName: 'Lead',
    }),
  });
  const cancelMeeting = (await createCancelRes.json()).data;

  await fetch(`${baseUrl}/api/meetings/${cancelMeeting.id}/attendees/2003`, {
    method: 'PATCH',
    headers: botHeaders,
    body: JSON.stringify({ status: 'ABSENT', penaltyAmount: 100000 }),
  });

  const cancelRes = await fetch(`${baseUrl}/api/meetings/${cancelMeeting.id}/cancel`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({ reason: 'Hoãn lịch do bảo trì cụm Survival' }),
  });
  const cancelJson = await cancelRes.json();
  assert.equal(cancelRes.status, 200, JSON.stringify(cancelJson));
  assert.equal(cancelJson.data.status, 'CANCELLED');
  assert.equal(cancelJson.data.recordingStatus, 'IDLE');
  assert.equal(cancelJson.data.penaltiesFinalized, true);
  assert.ok(cancelJson.data.attendees.every((a) => a.penaltyAmount === 0), 'Hủy họp phải xóa sạch tiền phạt');
});
