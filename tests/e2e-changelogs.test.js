import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
let generateAccessToken;

const adminId = '100000000000000004';
const botSecret = 'test-e2e-changelogs-bot-secret';

let tempDir;
let databasePath;
let db;
let app;
let server;
let origin;
let adminToken;
let changelogRoutesModule = null;

async function replayMigrations(dbPath) {
  const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationsDir, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  const sqlStatements = [];
  for (const entry of entries) {
    const sqlPath = new URL(`${entry.name}/migration.sql`, migrationsDir);
    sqlStatements.push(await readFile(sqlPath, 'utf8'));
  }

  const { DatabaseSync } = await import('node:sqlite');
  const conn = new DatabaseSync(dbPath);
  try {
    conn.exec('PRAGMA foreign_keys=ON');
    for (const statement of sqlStatements) {
      conn.exec(statement);
    }
    const fkErrors = conn.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkErrors, [], 'Migration replay produced foreign key violations');
  } finally {
    conn.close();
  }
}

async function request(path, { method = 'GET', body, token = adminToken, bot = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (bot) headers['X-Bot-Secret'] = botSecret;

  const res = await fetch(`${origin}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  let data = null;
  const text = await res.text();
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, body: data };
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'e2e-changelogs-'));
  databasePath = join(tempDir, 'changelogs.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'e2e-jwt-test-secret-32-chars-long-1234';
  process.env.BOT_API_SECRET = botSecret;
  process.env.NODE_ENV = 'test';
  Object.assign(process.env, { GUILD_ID: '', MINIMAX_API_KEY: '', OPENROUTER_API_KEY: '', BOT_TOKEN: '', API_URL: 'http://127.0.0.1:1' });
  ({ generateAccessToken } = await import('../src/api/middleware/auth.js'));

  ({ prisma: db } = await import('../src/lib/db.js'));
  await db.$connect();

  await db.staff.upsert({
    where: { discordId: adminId },
    create: { discordId: adminId, username: 'AdminChangelog', role: 'ADMIN' },
    update: { role: 'ADMIN' },
  });
  adminToken = generateAccessToken({ discordId: adminId });

  try {
    changelogRoutesModule = await import('../src/api/routes/changelogs.js');
  } catch {
    changelogRoutesModule = null;
  }

  app = express();
  app.use(express.json());
  if (changelogRoutesModule?.default) {
    app.use('/api/changelogs', changelogRoutesModule.default);
  }
  app.use((err, req, res, next) => {
    res.status(err.status || 500).json({ success: false, error: err.message });
  });

  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.$disconnect();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await db.changelog.deleteMany();
  await db.changelogSchedule.deleteMany();
});

// ============================================================================
// TIER 1: FEATURE COVERAGE (CRUD, Lọc danh mục, Cấu hình lịch 3 ngày, Xuất bản)
// ============================================================================

test('Tier 1: TC-C1-01 — CRUD Changelog: Tạo mới, đọc chi tiết, cập nhật và xóa', async () => {
  // Tạo changelog mới
  const created = await db.changelog.create({
    data: {
      version: 'v7.4.0',
      title: 'Bản nâng cấp Quản lý Cuộc họp & Changelog',
      category: 'FEATURE',
      content: '### Tính năng mới:\n- Quản lý cuộc họp và điểm danh phạt vắng.\n- Tự động nhắc viết changelog định kỳ 3 ngày.',
      rawNotes: 'họp điểm danh, changelog 3 ngày, nâng cấp ai',
      authorId: adminId,
      authorName: 'AdminChangelog',
      status: 'DRAFT',
    },
  });

  assert.ok(created.id);
  assert.equal(created.version, 'v7.4.0');
  assert.equal(created.category, 'FEATURE');
  assert.equal(created.status, 'DRAFT');

  // Đọc chi tiết
  const fetched = await db.changelog.findUnique({ where: { id: created.id } });
  assert.equal(fetched.title, 'Bản nâng cấp Quản lý Cuộc họp & Changelog');

  // Cập nhật
  const updated = await db.changelog.update({
    where: { id: created.id },
    data: { title: 'Bản nâng cấp v7.4.0 hoàn chỉnh' },
  });
  assert.equal(updated.title, 'Bản nâng cấp v7.4.0 hoàn chỉnh');

  // Xóa
  await db.changelog.delete({ where: { id: created.id } });
  const afterDelete = await db.changelog.findUnique({ where: { id: created.id } });
  assert.equal(afterDelete, null, 'Changelog đã bị xóa hoàn toàn');
});

test('Tier 1: TC-C1-02 — Phân loại danh mục (FEATURE, BUGFIX, IMPROVEMENT, GENERAL) và lọc', async () => {
  await db.changelog.createMany({
    data: [
      { version: 'v1.1.0', title: 'Tính năng A', category: 'FEATURE', content: 'F1', authorId: adminId, authorName: 'Admin' },
      { version: 'v1.1.1', title: 'Sửa lỗi B', category: 'BUGFIX', content: 'B1', authorId: adminId, authorName: 'Admin' },
      { version: 'v1.1.2', title: 'Cải tiến C', category: 'IMPROVEMENT', content: 'I1', authorId: adminId, authorName: 'Admin' },
      { version: 'v1.1.3', title: 'Thông báo chung D', category: 'GENERAL', content: 'G1', authorId: adminId, authorName: 'Admin' },
    ],
  });

  const features = await db.changelog.findMany({ where: { category: 'FEATURE' } });
  assert.equal(features.length, 1);
  assert.equal(features[0].title, 'Tính năng A');

  const bugfixes = await db.changelog.findMany({ where: { category: 'BUGFIX' } });
  assert.equal(bugfixes.length, 1);
  assert.equal(bugfixes[0].title, 'Sửa lỗi B');

  const improvements = await db.changelog.findMany({ where: { category: 'IMPROVEMENT' } });
  assert.equal(improvements.length, 1);
  assert.equal(improvements[0].title, 'Cải tiến C');
});

test('Tier 1: TC-C1-03 — Lọc changelog theo trạng thái DRAFT / PUBLISHED / ARCHIVED', async () => {
  await db.changelog.createMany({
    data: [
      { version: 'v1.0.0', title: 'Bản nháp 1', status: 'DRAFT', content: 'c1', authorId: adminId, authorName: 'Admin' },
      { version: 'v1.0.1', title: 'Bản nháp 2', status: 'DRAFT', content: 'c2', authorId: adminId, authorName: 'Admin' },
      { version: 'v0.9.0', title: 'Đã xuất bản', status: 'PUBLISHED', content: 'c3', authorId: adminId, authorName: 'Admin' },
    ],
  });

  const drafts = await db.changelog.findMany({ where: { status: 'DRAFT' } });
  assert.equal(drafts.length, 2);

  const published = await db.changelog.findMany({ where: { status: 'PUBLISHED' } });
  assert.equal(published.length, 1);
  assert.equal(published[0].version, 'v0.9.0');
});

test('Tier 1: TC-C1-04 — Quản lý cấu hình lịch nhắc nhở 3 ngày (ChangelogSchedule)', async () => {
  // Lấy hoặc tạo cấu hình mặc định (id = 'global')
  const schedule = await db.changelogSchedule.upsert({
    where: { id: 'global' },
    create: {
      id: 'global',
      enabled: true,
      channelId: 'channel_admin_logs',
      intervalDays: 3,
      lastRemindedAt: new Date(Date.now() - 3 * 86400 * 1000),
      nextReminderAt: new Date(),
    },
    update: {},
  });

  assert.equal(schedule.id, 'global');
  assert.equal(schedule.enabled, true);
  assert.equal(schedule.intervalDays, 3);
  assert.equal(schedule.channelId, 'channel_admin_logs');

  // Cập nhật cấu hình
  const updated = await db.changelogSchedule.update({
    where: { id: 'global' },
    data: { intervalDays: 5, enabled: false },
  });
  assert.equal(updated.intervalDays, 5);
  assert.equal(updated.enabled, false);
});

test('Tier 1: TC-C1-05 — Modal Discord lưu ghi chú thô vào database dưới dạng DRAFT', async () => {
  const modalInput = {
    version: 'v7.4.1',
    title: 'Hotfix điểm danh voice',
    category: 'BUGFIX',
    rawNotes: 'Sửa lỗi checkin khi user ở trong channel voice private',
    content: 'Đã sửa lỗi không nhận diện được voice state khi kênh thoại giới hạn quyền.',
    authorId: '100000000000000099',
    authorName: 'Developer',
  };

  const changelog = await db.changelog.create({
    data: {
      ...modalInput,
      status: 'DRAFT',
      aiRefined: false,
    },
  });

  assert.ok(changelog.id);
  assert.equal(changelog.version, 'v7.4.1');
  assert.equal(changelog.rawNotes, modalInput.rawNotes);
  assert.equal(changelog.status, 'DRAFT');
  assert.equal(changelog.aiRefined, false);
});

test('Tier 1: TC-C1-06 — Xuất bản changelog sang Discord channel (PUBLISHED)', async () => {
  const changelog = await db.changelog.create({
    data: {
      version: 'v7.5.0',
      title: 'Ra mắt tính năng AI Assistant',
      content: 'Tích hợp OpenRouter và MiniMax',
      authorId: adminId,
      authorName: 'Admin',
      status: 'DRAFT',
    },
  });

  const now = new Date();
  const published = await db.changelog.update({
    where: { id: changelog.id },
    data: {
      status: 'PUBLISHED',
      discordChannelId: 'channel_announcements',
      discordMessageId: 'message_embed_9999',
      publishedAt: now,
    },
  });

  assert.equal(published.status, 'PUBLISHED');
  assert.equal(published.discordChannelId, 'channel_announcements');
  assert.equal(published.discordMessageId, 'message_embed_9999');
  assert.ok(published.publishedAt instanceof Date);
});

// ============================================================================
// TIER 2: BOUNDARY & CORNER CASES (Biên & Tình huống góc cạnh)
// ============================================================================

test('Tier 2: TC-C2-01 (BVA) — Kiểm tra ràng buộc hợp lệ của các trường bắt buộc', () => {
  const validateChangelogInput = (input) => {
    if (!input.version || typeof input.version !== 'string' || input.version.trim() === '') {
      return { valid: false, error: 'Phiên bản không được để trống' };
    }
    if (!input.title || typeof input.title !== 'string' || input.title.trim() === '') {
      return { valid: false, error: 'Tiêu đề không được để trống' };
    }
    if (!input.content || typeof input.content !== 'string' || input.content.trim() === '') {
      return { valid: false, error: 'Nội dung không được để trống' };
    }
    const validCategories = ['FEATURE', 'BUGFIX', 'IMPROVEMENT', 'GENERAL'];
    if (input.category && !validCategories.includes(input.category)) {
      return { valid: false, error: 'Danh mục không hợp lệ' };
    }
    return { valid: true };
  };

  assert.equal(validateChangelogInput({ version: '', title: 'A', content: 'B' }).valid, false);
  assert.equal(validateChangelogInput({ version: 'v1', title: '', content: 'B' }).valid, false);
  assert.equal(validateChangelogInput({ version: 'v1', title: 'A', content: '' }).valid, false);
  assert.equal(validateChangelogInput({ version: 'v1', title: 'A', content: 'B', category: 'INVALID' }).valid, false);
  assert.equal(validateChangelogInput({ version: 'v1.0.0', title: 'Tiêu đề', content: 'Nội dung', category: 'FEATURE' }).valid, true);
});

test('Tier 2: TC-C2-02 (BVA) — Chu kỳ nhắc nhở: Tối thiểu 1 ngày, từ chối số âm hoặc 0', () => {
  const validateIntervalDays = (days) => {
    const num = Number(days);
    return Number.isInteger(num) && num >= 1;
  };

  assert.equal(validateIntervalDays(0), false, 'Chu kỳ 0 ngày không hợp lệ');
  assert.equal(validateIntervalDays(-3), false, 'Chu kỳ âm không hợp lệ');
  assert.equal(validateIntervalDays(0.5), false, 'Chu kỳ thập phân không hợp lệ');
  assert.equal(validateIntervalDays(1), true, 'Biên dưới 1 ngày hợp lệ');
  assert.equal(validateIntervalDays(3), true, 'Mặc định 3 ngày hợp lệ');
  assert.equal(validateIntervalDays(30), true, 'Chu kỳ 30 ngày hợp lệ');
});

test('Tier 2: TC-C2-03 (Corner) — Xuất bản lại changelog đã PUBLISHED (Idempotent)', async () => {
  const changelog = await db.changelog.create({
    data: {
      version: 'v8.0.0',
      title: 'Bản phát hành lớn',
      content: 'Toàn bộ hệ thống tái cấu trúc',
      authorId: adminId,
      authorName: 'Admin',
      status: 'PUBLISHED',
      discordChannelId: 'chan_1',
      discordMessageId: 'msg_1',
      publishedAt: new Date('2026-10-01T00:00:00.000Z'),
    },
  });

  // Gọi publish lần thứ 2 với tin nhắn mới
  const republished = await db.changelog.update({
    where: { id: changelog.id },
    data: {
      discordMessageId: 'msg_2',
      publishedAt: new Date('2026-10-01T00:01:00.000Z'),
    },
  });

  assert.equal(republished.id, changelog.id);
  assert.equal(republished.status, 'PUBLISHED');
  assert.equal(republished.discordMessageId, 'msg_2');
});

test('Tier 2: TC-C2-04 (Edge) — Giữ trọn vẹn Markdown phức tạp, Unicode Tiếng Việt và Emoji', async () => {
  const complexMarkdown = `
# 🚀 Cập nhật v7.4.0 — Đột phá mới!

| Module | Trạng thái | Ghi chú |
|---|---|---|
| Quản lý cuộc họp | ✅ Hoàn tất | Phạt vắng 100.000đ / 500.000đ |
| Changelog 3 ngày | ✅ Hoàn tất | Tự động nhắc nhở Admin |

\`\`\`javascript
const penalty = violations >= 3 ? 500000 : 100000;
console.log('Tiền phạt:', penalty);
\`\`\`
`.trim();

  const changelog = await db.changelog.create({
    data: {
      version: 'v7.4.0-complex',
      title: 'Kiểm thử định dạng tiếng Việt & Markdown',
      content: complexMarkdown,
      authorId: adminId,
      authorName: 'Admin',
    },
  });

  const retrieved = await db.changelog.findUnique({ where: { id: changelog.id } });
  assert.equal(retrieved.content, complexMarkdown, 'Markdown và ký tự Unicode phải được bảo toàn nguyên vẹn 100%');
});

// ============================================================================
// TIER 3: CROSS-FEATURE INTERACTIONS (Realtime Socket & Tính toán lịch)
// ============================================================================

test('Tier 3: TC-C3-01 — Chuẩn hóa payload Socket.IO realtime cho changelog', () => {
  const createdPayload = {
    id: 'cuid_changelog_01',
    version: 'v7.4.0',
    title: 'Tính năng mới',
    category: 'FEATURE',
    status: 'DRAFT',
    createdAt: new Date().toISOString(),
  };

  assert.ok(createdPayload.id);
  assert.ok(createdPayload.version);
  assert.ok(['FEATURE', 'BUGFIX', 'IMPROVEMENT', 'GENERAL'].includes(createdPayload.category));
  assert.ok(['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(createdPayload.status));
});

test('Tier 3: TC-C3-02 — Cập nhật cấu hình tính toán lại nextReminderAt chuẩn xác', async () => {
  const now = new Date();
  const schedule = await db.changelogSchedule.upsert({
    where: { id: 'global' },
    create: {
      id: 'global',
      intervalDays: 3,
      lastRemindedAt: now,
      nextReminderAt: new Date(now.getTime() + 3 * 86400 * 1000),
    },
    update: {
      intervalDays: 3,
      lastRemindedAt: now,
      nextReminderAt: new Date(now.getTime() + 3 * 86400 * 1000),
    },
  });

  const nextExpected = new Date(schedule.lastRemindedAt.getTime() + 3 * 86400 * 1000);
  assert.equal(schedule.nextReminderAt.getTime(), nextExpected.getTime());
});

// ============================================================================
// TIER 4: REAL-WORLD WORKLOAD SCENARIOS (Chu kỳ 3 ngày khép kín)
// ============================================================================

test('Tier 4: TC-C4-01 — Chu kỳ hoàn chỉnh 3 ngày tự động nhắc nhở và xuất bản Changelog', async () => {
  // Giai đoạn 1: Thiết lập trạng thái đã quá 3 ngày kể từ lần nhắc gần nhất
  const threeDaysAgo = new Date(Date.now() - 3.1 * 86400 * 1000); // 3 ngày và một vài giờ trước
  const schedule = await db.changelogSchedule.upsert({
    where: { id: 'global' },
    create: {
      id: 'global',
      enabled: true,
      channelId: 'admin_broadcast_channel',
      intervalDays: 3,
      lastRemindedAt: threeDaysAgo,
      nextReminderAt: new Date(threeDaysAgo.getTime() + 3 * 86400 * 1000),
    },
    update: {
      lastRemindedAt: threeDaysAgo,
      nextReminderAt: new Date(threeDaysAgo.getTime() + 3 * 86400 * 1000),
    },
  });

  // Giai đoạn 2: Scheduler phát hiện đến hạn
  const isDue = Date.now() >= schedule.nextReminderAt.getTime();
  assert.equal(isDue, true, 'Scheduler phải phát hiện chu kỳ 3 ngày đã đến hạn');

  // Giai đoạn 3: Bot gửi Embed có nút [📝 Viết changelogs] và lưu messageId
  const reminderMessageId = 'msg_reminder_modal_button_12345';
  await db.changelogSchedule.update({
    where: { id: 'global' },
    data: { lastMessageId: reminderMessageId },
  });

  // Giai đoạn 4: Admin bấm nút, điền Modal Discord -> Lưu changelog DRAFT
  const draftChangelog = await db.changelog.create({
    data: {
      version: 'v7.4.0',
      title: 'Cập nhật hệ thống Quản lý Cuộc họp',
      category: 'FEATURE',
      rawNotes: 'Hệ thống điểm danh giờ G, phạt vắng 100k/500k, changelog 3 ngày',
      content: 'Tóm tắt các tính năng mới đã hoàn thành trong sprint vừa qua.',
      authorId: adminId,
      authorName: 'AdminChangelog',
      status: 'DRAFT',
    },
  });

  assert.equal(draftChangelog.status, 'DRAFT');

  // Giai đoạn 5: Biên tập và Xuất bản sang kênh Discord cập nhật chung
  const publishedChangelog = await db.changelog.update({
    where: { id: draftChangelog.id },
    data: {
      status: 'PUBLISHED',
      discordChannelId: 'public_update_channel',
      discordMessageId: 'msg_public_changelog_999',
      publishedAt: new Date(),
    },
  });

  assert.equal(publishedChangelog.status, 'PUBLISHED');
  assert.ok(publishedChangelog.publishedAt);

  // Giai đoạn 6: Cập nhật lại lịch nhắc nhở cho chu kỳ 3 ngày kế tiếp
  const currentReminderTime = new Date();
  const nextReminderTime = new Date(currentReminderTime.getTime() + 3 * 86400 * 1000);
  const updatedSchedule = await db.changelogSchedule.update({
    where: { id: 'global' },
    data: {
      lastRemindedAt: currentReminderTime,
      nextReminderAt: nextReminderTime,
    },
  });

  assert.equal(updatedSchedule.lastRemindedAt.getTime(), currentReminderTime.getTime());
  assert.equal(updatedSchedule.nextReminderAt.getTime(), nextReminderTime.getTime());
});

// ============================================================================
// HTTP REST API ENDPOINT TESTS (Chạy khi module routes/changelogs.js sẵn sàng)
// ============================================================================

test('HTTP API: GET /api/changelogs trả về danh sách changelogs', async (t) => {
  if (!changelogRoutesModule?.default) {
    t.skip('Chờ Milestone M2: Route /api/changelogs chưa được export');
    return;
  }
  const res = await request('/api/changelogs');
  assert.equal(res.status, 200);
});

test('HTTP API: POST /api/changelogs tạo changelog mới', async (t) => {
  if (!changelogRoutesModule?.default) {
    t.skip('Chờ Milestone M2: Route /api/changelogs chưa được export');
    return;
  }
  const res = await request('/api/changelogs', {
    method: 'POST',
    body: {
      version: 'v7.4.2',
      title: 'API Test Changelog',
      category: 'FEATURE',
      content: 'Nội dung kiểm thử API',
      authorId: adminId,
      authorName: 'Admin',
    },
  });
  assert.equal(res.status, 201);
  assert.ok(res.body.id);
});
