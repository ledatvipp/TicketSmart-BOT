import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const adminId = '100000000000000001';
const botSecret = 'test-changelogs-api-bot-secret';

let tempDir;
let databasePath;
let db;
let app;
let server;
let origin;
let adminToken;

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
  tempDir = await mkdtemp(join(tmpdir(), 'changelogs-api-test-'));
  databasePath = join(tempDir, 'changelogs.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'changelogs-api-jwt-test-secret-32-chars-long';
  process.env.BOT_API_SECRET = botSecret;
  process.env.NODE_ENV = 'test';
  Object.assign(process.env, { GUILD_ID: '', MINIMAX_API_KEY: '', OPENROUTER_API_KEY: '', BOT_TOKEN: '', API_URL: 'http://127.0.0.1:1' });

  const { prisma } = await import('../src/lib/db.js');
  db = prisma;
  await db.$connect();

  await db.staff.upsert({
    where: { discordId: adminId },
    create: { discordId: adminId, username: 'AdminTester', role: 'ADMIN' },
    update: { role: 'ADMIN' },
  });

  const { generateAccessToken } = await import('../src/api/middleware/auth.js');
  adminToken = generateAccessToken({ discordId: adminId });

  const { default: changelogsRouter } = await import('../src/api/routes/changelogs.js');

  app = express();
  app.use(express.json());
  app.use('/api/changelogs', changelogsRouter);
  app.use((err, req, res, next) => {
    res.status(err.status || err.statusCode || 500).json({ success: false, message: err.message });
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
// TESTS: CHANGELOGS REST API
// ============================================================================

test('POST /api/changelogs: Tạo changelog mới thành công', async () => {
  const res = await request('/api/changelogs', {
    method: 'POST',
    body: {
      version: 'v7.4.0',
      title: 'Ra mắt hệ thống điểm danh cuộc họp',
      category: 'FEATURE',
      content: 'Bổ sung tính năng thông báo trước giờ G và điểm danh vào voice.',
      rawNotes: 'Điểm danh voice 5p, phạt 100k',
      tags: ['meetings', 'attendance'],
    },
  });

  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.ok(res.body.id);
  assert.equal(res.body.data.version, 'v7.4.0');
  assert.equal(res.body.data.status, 'DRAFT');
  assert.equal(res.body.data.category, 'FEATURE');
});

test('GET /api/changelogs: Danh sách changelogs có tìm kiếm, lọc category và phân trang', async () => {
  await request('/api/changelogs', {
    method: 'POST',
    body: {
      version: 'v7.4.0',
      title: 'Cập nhật hệ thống Ticket',
      category: 'IMPROVEMENT',
      content: 'Tối ưu hiệu năng tìm kiếm tri thức',
    },
  });
  await request('/api/changelogs', {
    method: 'POST',
    body: {
      version: 'v7.4.1',
      title: 'Sửa lỗi phân quyền Voice',
      category: 'BUGFIX',
      content: 'Khắc phục lỗi không thể join phòng họp',
    },
  });

  const resList = await request('/api/changelogs?page=1&limit=10');
  assert.equal(resList.status, 200);
  assert.equal(resList.body.success, true);
  assert.equal(resList.body.data.length, 2);
  assert.equal(resList.body.pagination.total, 2);

  const resFilter = await request('/api/changelogs?category=BUGFIX');
  assert.equal(resFilter.status, 200);
  assert.equal(resFilter.body.data.length, 1);
  assert.equal(resFilter.body.data[0].version, 'v7.4.1');

  const resSearch = await request('/api/changelogs?search=Ticket');
  assert.equal(resSearch.status, 200);
  assert.equal(resSearch.body.data.length, 1);
  assert.equal(resSearch.body.data[0].version, 'v7.4.0');
});

test('GET /api/changelogs/:id: Xem chi tiết changelog và xử lý 404', async () => {
  const created = await request('/api/changelogs', {
    method: 'POST',
    body: {
      version: 'v7.4.2',
      title: 'Changelog Chi Tiết',
      category: 'FEATURE',
      content: 'Nội dung chi tiết bản phát hành',
    },
  });

  const resDetail = await request(`/api/changelogs/${created.body.id}`);
  assert.equal(resDetail.status, 200);
  assert.equal(resDetail.body.data.id, created.body.id);
  assert.equal(resDetail.body.data.title, 'Changelog Chi Tiết');

  const resNotFound = await request('/api/changelogs/invalid_cuid_123');
  assert.equal(resNotFound.status, 404);
  assert.equal(resNotFound.body.success, false);
});

test('PUT /api/changelogs/:id: Cập nhật nội dung changelog', async () => {
  const created = await request('/api/changelogs', {
    method: 'POST',
    body: {
      version: 'v7.4.3',
      title: 'Tiêu đề bản nháp',
      category: 'GENERAL',
      content: 'Nội dung phác thảo ban đầu',
    },
  });

  const resUpdate = await request(`/api/changelogs/${created.body.id}`, {
    method: 'PUT',
    body: {
      title: 'Tiêu đề chính thức',
      content: 'Nội dung đã được biên tập lại hoàn chỉnh',
      category: 'FEATURE',
    },
  });

  assert.equal(resUpdate.status, 200);
  assert.equal(resUpdate.body.data.title, 'Tiêu đề chính thức');
  assert.equal(resUpdate.body.data.category, 'FEATURE');
});

test('DELETE /api/changelogs/:id: Xóa changelog', async () => {
  const created = await request('/api/changelogs', {
    method: 'POST',
    body: {
      version: 'v7.4.4',
      title: 'Changelog Sắp Xóa',
      content: 'Tạm thời',
    },
  });

  const resDelete = await request(`/api/changelogs/${created.body.id}`, {
    method: 'DELETE',
  });
  assert.equal(resDelete.status, 200);
  assert.equal(resDelete.body.success, true);

  const check = await db.changelog.findUnique({ where: { id: created.body.id } });
  assert.equal(check, null);
});

test('POST /api/changelogs/:id/publish: Xuất bản changelog sang kênh Discord', async () => {
  const created = await request('/api/changelogs', {
    method: 'POST',
    body: {
      version: 'v7.5.0',
      title: 'Bản Cập Nhật Lớn',
      content: 'Chi tiết các tính năng mới trong bản 7.5.0',
    },
  });

  const resPublish = await request(`/api/changelogs/${created.body.id}/publish`, {
    method: 'POST',
    body: {
      discordChannelId: '987654321012345678',
      discordMessageId: '123456789098765432',
    },
  });

  assert.equal(resPublish.status, 200);
  assert.equal(resPublish.body.data.status, 'PUBLISHED');
  assert.ok(resPublish.body.data.publishedAt);
  assert.equal(resPublish.body.data.discordChannelId, '987654321012345678');
  assert.equal(resPublish.body.data.discordMessageId, '123456789098765432');
});

test('POST /api/changelogs/:id/ai-refine: AI định dạng Markdown chuyên nghiệp và tóm tắt', async () => {
  const created = await request('/api/changelogs', {
    method: 'POST',
    body: {
      version: 'v7.5.1',
      title: 'Cải tiến AI và Bot',
      category: 'IMPROVEMENT',
      content: 'Chưa có format',
      rawNotes: '- sửa lỗi voice lag\n- thêm nút điểm danh\n- tối ưu tốc độ sql',
    },
  });

  const resRefine = await request(`/api/changelogs/${created.body.id}/ai-refine`, {
    method: 'POST',
  });

  assert.equal(resRefine.status, 200);
  assert.equal(resRefine.body.success, true);
  assert.equal(resRefine.body.data.aiRefined, true);
  assert.ok(resRefine.body.data.aiSummary);
  assert.match(resRefine.body.data.content, /v7\.5\.1|Cải tiến/i);
});

// ============================================================================
// TESTS: CHANGELOG SCHEDULE CONFIG
// ============================================================================

test('GET /api/changelogs/schedule/config: Tự động upsert và trả về cấu hình lịch 3 ngày', async () => {
  const res = await request('/api/changelogs/schedule/config');

  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.id, 'global');
  assert.equal(res.body.data.enabled, true);
  assert.equal(res.body.data.intervalDays, 3);
});

test('PUT /api/changelogs/schedule/config: Cập nhật cấu hình lịch nhắc nhở 3 ngày', async () => {
  const res = await request('/api/changelogs/schedule/config', {
    method: 'PUT',
    body: {
      enabled: true,
      channelId: '112233445566778899',
      intervalDays: 3,
      lastMessageId: '998877665544332211',
    },
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.channelId, '112233445566778899');
  assert.equal(res.body.data.intervalDays, 3);
  assert.equal(res.body.data.lastMessageId, '998877665544332211');
});

test('GET /api/changelogs/schedule/config: Tự động chuẩn hóa chu kỳ 10 ngày cũ sang 3 ngày/lần', async () => {
  const lastReminded = new Date('2026-10-20T00:00:00.000Z');
  await db.changelogSchedule.create({
    data: {
      id: 'global',
      enabled: true,
      intervalDays: 10,
      lastRemindedAt: lastReminded,
      nextReminderAt: new Date(lastReminded.getTime() + 10 * 86400 * 1000),
    },
  });

  const res = await request('/api/changelogs/schedule/config');
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.intervalDays, 3);

  const expectedNext = new Date(lastReminded.getTime() + 3 * 86400 * 1000).toISOString();
  assert.equal(new Date(res.body.data.nextReminderAt).toISOString(), expectedNext);

  const { buildChangelogReminderPresentation } = await import('../src/bot/ui/changelog-presentation.js');
  const presentation = buildChangelogReminderPresentation({ intervalDays: 10 });
  const embedJson = presentation.embeds[0].toJSON();
  assert.match(embedJson.title, /\(3 NGÀY\)/);
  assert.match(embedJson.fields[0].value, /\(3 ngày\/lần\)/);
});

test('POST /api/changelogs/broadcast & publish: Tự động thêm reaction Like (👍) và Dislike (👎) vào Update Log Embed', async () => {
  const originalFetch = global.fetch;
  const originalToken = process.env.BOT_TOKEN;
  process.env.BOT_TOKEN = 'mock-bot-token-for-reactions';

  const discordCalls = [];
  global.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    if (urlStr.startsWith('https://discord.com/api/v10/')) {
      discordCalls.push({ url: urlStr, method: init.method || 'GET', body: init.body });
      if (urlStr.endsWith('/messages') && (init.method || 'GET') === 'POST') {
        return new Response(JSON.stringify({ id: '999888777666555444' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.includes('/reactions/') && init.method === 'PUT') {
        return new Response(null, { status: 204 });
      }
    }
    return originalFetch(url, init);
  };

  try {
    const resBroadcast = await request('/api/changelogs/broadcast', {
      method: 'POST',
      body: {
        version: 'v7.6.0',
        title: 'Bản Cập Nhật Hệ Thống Reaction',
        category: 'FEATURE',
        content: '### 🌐 Cụm: Skyblock\n- Thêm hệ thống đánh giá Like / Dislike cho Update Log.',
        summary: 'Cập nhật đánh giá nhanh trên Discord',
        discordChannelId: '123456789012345678',
      },
    });

    assert.equal(resBroadcast.status, 201);
    assert.equal(resBroadcast.body.success, true);
    assert.equal(resBroadcast.body.discordMessageId, '999888777666555444');

    const reactionCalls = discordCalls.filter((c) => c.url.includes('/reactions/') && c.method === 'PUT');
    assert.equal(reactionCalls.length, 2, 'Phải gọi đúng 2 request PUT reaction (Like 👍 và Dislike 👎)');
    assert.ok(reactionCalls[0].url.includes(encodeURIComponent('👍')), 'Reaction đầu tiên phải là 👍');
    assert.ok(reactionCalls[1].url.includes(encodeURIComponent('👎')), 'Reaction thứ hai phải là 👎');
  } finally {
    global.fetch = originalFetch;
    process.env.BOT_TOKEN = originalToken;
  }
});

test('POST /api/changelogs/bot/record: Tách riêng DRAFT theo từng Cụm khi trùng version và chỉ gộp khi trùng cả Cụm', async () => {
  const sameVersion = 'v26.11.14';

  const resSky1 = await request('/api/changelogs/bot/record', {
    method: 'POST',
    body: {
      cluster: 'Skyblock',
      version: sameVersion,
      title: 'Cập nhật đảo Skyblock',
      rawNotes: '- Thêm Đảo Băng',
      category: 'FEATURE',
    },
  });
  assert.equal(resSky1.status, 201);
  assert.equal(resSky1.body.patched, false);
  const skyId = resSky1.body.data.id;

  const resSmp1 = await request('/api/changelogs/bot/record', {
    method: 'POST',
    body: {
      cluster: 'SMP',
      version: sameVersion,
      title: 'Cân bằng PvP SMP',
      rawNotes: '- Cân bằng sát thương kiếm',
      category: 'BALANCE',
    },
  });
  assert.equal(resSmp1.status, 201);
  assert.equal(resSmp1.body.patched, false);
  const smpId = resSmp1.body.data.id;
  assert.notEqual(skyId, smpId, 'Skyblock và SMP dùng chung version nhưng phải tạo 2 DRAFT tách biệt');

  const resSky2 = await request('/api/changelogs/bot/record', {
    method: 'POST',
    body: {
      cluster: 'Skyblock',
      version: sameVersion,
      title: 'Cập nhật bổ sung Skyblock',
      rawNotes: '- Sửa lỗi drop ngọc',
      category: 'BUGFIX',
    },
  });
  assert.equal(resSky2.status, 200);
  assert.equal(resSky2.body.patched, true, 'Ghi thêm cùng Cụm Skyblock & cùng version phải gộp (patched: true) vào đúng draft Skyblock');
  assert.equal(resSky2.body.data.id, skyId);
  assert.match(resSky2.body.data.rawNotes, /Thêm Đảo Băng/);
  assert.match(resSky2.body.data.rawNotes, /Sửa lỗi drop ngọc/);

  const smpAfter = await request(`/api/changelogs/${smpId}`);
  assert.equal(smpAfter.status, 200);
  assert.ok(!smpAfter.body.data.rawNotes.includes('drop ngọc'), 'Bản nháp SMP không được bị ghi đè hay trộn');
});

test('Broadcast v2: allowed_mentions an toàn, tự chia 2 Embed >3800 ký tự, Crosspost, Thread, Live Edit PATCH và DELETE ?deleteDiscordMessage=true', async () => {
  const originalFetch = global.fetch;
  const originalToken = process.env.BOT_TOKEN;
  process.env.BOT_TOKEN = 'mock-bot-token-broadcast-v2';

  const discordCalls = [];
  global.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    const method = (init.method || 'GET').toUpperCase();
    if (urlStr.startsWith('https://discord.com/api/v10/')) {
      discordCalls.push({ url: urlStr, method, body: init.body });
      if (urlStr.endsWith('/messages') && method === 'POST') {
        return new Response(JSON.stringify({ id: '888777666555444333' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.includes('/messages/888777666555444333') && method === 'PATCH') {
        return new Response(JSON.stringify({ id: '888777666555444333' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.endsWith('/crosspost') && method === 'POST') {
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.endsWith('/threads') && method === 'POST') {
        return new Response(JSON.stringify({ id: 'thread_999' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.includes('/reactions/') && method === 'PUT') {
        return new Response(null, { status: 204 });
      }
      if (urlStr.endsWith('/messages/888777666555444333') && method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
    }
    return originalFetch(url, init);
  };

  try {
    const longContent = Array.from(
      { length: 70 },
      (_, idx) => `- Mục cập nhật chi tiết số ${idx + 1}: Cải thiện hiệu năng hệ thống đồng bộ cụm và nhiệm vụ ngày.`
    ).join('\n');
    assert.ok(longContent.length > 4200, 'Nội dung test phải dài hơn 4200 ký tự để kích hoạt tách 2 Embed');

    const resBroadcast = await request('/api/changelogs/broadcast', {
      method: 'POST',
      body: {
        version: 'v8.0.0',
        title: 'Bản Cập Nhật Lớn v2',
        category: 'FEATURE',
        content: longContent,
        summary: 'Tóm tắt bản cập nhật lớn',
        discordChannelId: '123456789012345678',
        mentionText: '@everyone <@&555666777888999000>',
        autoCrosspost: true,
        createThread: true,
      },
    });

    assert.equal(resBroadcast.status, 201);
    assert.equal(resBroadcast.body.success, true);
    assert.equal(resBroadcast.body.discordMessageId, '888777666555444333');
    const publishedId = resBroadcast.body.data.id;

    const postMsgCall = discordCalls.find((c) => c.url.endsWith('/messages') && c.method === 'POST');
    assert.ok(postMsgCall, 'Phải gửi POST /messages tới Discord');
    const sentPayload = JSON.parse(postMsgCall.body);
    assert.equal(sentPayload.embeds.length, 2, 'Nội dung >3800 ký tự phải được chia thành 2 Embed');
    assert.deepEqual(sentPayload.allowed_mentions?.parse, ['everyone']);
    assert.deepEqual(sentPayload.allowed_mentions?.roles, ['555666777888999000']);

    assert.ok(
      discordCalls.some((c) => c.url.endsWith('/messages/888777666555444333/crosspost') && c.method === 'POST'),
      'Phải gọi /crosspost khi autoCrosspost=true'
    );
    assert.ok(
      discordCalls.some((c) => c.url.endsWith('/messages/888777666555444333/threads') && c.method === 'POST'),
      'Phải gọi /threads khi createThread=true'
    );

    // Live Edit (editExistingMessage: true) phải PATCH đúng messageId cũ thay vì POST mới
    const postCountBefore = discordCalls.filter((c) => c.url.endsWith('/messages') && c.method === 'POST').length;
    const resLiveEdit = await request('/api/changelogs/broadcast', {
      method: 'POST',
      body: {
        changelogId: publishedId,
        editExistingMessage: true,
        version: 'v8.0.0',
        title: 'Bản Cập Nhật Lớn v2 (Đã sửa)',
        category: 'FEATURE',
        content: '- Đã chỉnh sửa nội dung trực tiếp trên tin nhắn Discord cũ.',
        discordChannelId: '123456789012345678',
      },
    });
    assert.equal(resLiveEdit.status, 200);
    assert.equal(resLiveEdit.body.success, true);
    const postCountAfter = discordCalls.filter((c) => c.url.endsWith('/messages') && c.method === 'POST').length;
    assert.equal(postCountAfter, postCountBefore, 'Live Edit không được tạo POST message mới');
    assert.ok(
      discordCalls.some((c) => c.url.endsWith('/messages/888777666555444333') && c.method === 'PATCH'),
      'Live Edit phải gọi PATCH đúng messageId'
    );

    // Xóa đồng bộ tin nhắn Discord
    const resDelete = await request(`/api/changelogs/${publishedId}?deleteDiscordMessage=true`, {
      method: 'DELETE',
    });
    assert.equal(resDelete.status, 200);
    assert.equal(resDelete.body.success, true);
    assert.equal(resDelete.body.discordMessageDeleted, true);
    assert.ok(
      discordCalls.some((c) => c.url.endsWith('/messages/888777666555444333') && c.method === 'DELETE'),
      'DELETE ?deleteDiscordMessage=true phải gọi Discord DELETE message'
    );
  } finally {
    global.fetch = originalFetch;
    process.env.BOT_TOKEN = originalToken;
  }
});

test('changelogs API v3 supports cluster filter, schedule-broadcast/run-due, pin toggle and live stats', async () => {
  await request('/api/changelogs/bot/record', {
    method: 'POST',
    bot: true,
    body: {
      cluster: 'SMP',
      version: 'v9.0.1',
      title: '[SMP] Mở Đấu Trường',
      content: '- Thêm PvP Arena mới',
      category: 'EVENT',
      authorId: adminId,
      authorName: 'LeDat',
    },
  });
  await request('/api/changelogs/bot/record', {
    method: 'POST',
    bot: true,
    body: {
      cluster: 'Skyblock',
      version: 'v9.0.1',
      title: '[Skyblock] Đảo Pha Lê',
      content: '- Thêm Minion mới',
      category: 'FEATURE',
      authorId: adminId,
      authorName: 'LeDat',
    },
  });

  // 1. Lọc theo Cụm
  const smpOnly = await request('/api/changelogs?cluster=SMP');
  assert.equal(smpOnly.status, 200);
  assert.equal(smpOnly.body.data.length, 1);
  assert.match(smpOnly.body.data[0].title, /\[SMP\]/);

  // Mock Discord REST API cho schedule/run-due, pin toggle và stats reactions
  const originalFetch = global.fetch;
  const originalToken = process.env.BOT_TOKEN;
  process.env.BOT_TOKEN = 'test-discord-bot-token-v3';
  const discordCalls = [];

  global.fetch = async (url, init = {}) => {
    const strUrl = String(url);
    if (!strUrl.startsWith('https://discord.com/api/')) {
      return originalFetch(url, init);
    }
    const method = (init.method || 'GET').toUpperCase();
    discordCalls.push({ url: strUrl, method });

    if (strUrl.endsWith('/messages') && method === 'POST') {
      return new Response(JSON.stringify({ id: '999000111222333444' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (strUrl.includes('/messages/999000111222333444') && method === 'GET') {
      return new Response(
        JSON.stringify({
          id: '999000111222333444',
          reactions: [
            { emoji: { name: '👍' }, count: 8, me: true },
            { emoji: { name: '👎' }, count: 2, me: true },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    // 2. Hẹn giờ phát sóng (gửi mốc tương lai -> cập nhật tag đến hạn để test run-due)
    const futureIso = new Date(Date.now() + 120_000).toISOString();
    const resSched = await request('/api/changelogs/schedule-broadcast', {
      method: 'POST',
      body: {
        version: 'v9.1.0',
        title: '[SMP] Bản Tin Hẹn Giờ',
        category: 'EVENT',
        content: '- Tự động phát sóng đúng giờ',
        discordChannelId: '123456789012345678',
        scheduledAt: futureIso,
        pinMessage: true,
      },
    });
    assert.equal(resSched.status, 201);
    assert.equal(resSched.body.data.status, 'SCHEDULED');
    const scheduledId = resSched.body.data.id;

    // Tua thời gian scheduledAt trong tag sched:<JSON> về quá khứ 5 giây để run-due xử lý ngay
    const currentTags = JSON.parse(resSched.body.data.tags || '[]');
    const pastIso = new Date(Date.now() - 5_000).toISOString();
    const updatedTags = currentTags.map((t) => {
      if (String(t).startsWith('sched:')) {
        const meta = JSON.parse(String(t).slice('sched:'.length));
        return `sched:${JSON.stringify({ ...meta, scheduledAt: pastIso })}`;
      }
      return t;
    });
    await db.changelog.update({
      where: { id: scheduledId },
      data: { tags: JSON.stringify(updatedTags) },
    });

    // 3. Run due scheduled changelogs
    const resRunDue = await request('/api/changelogs/schedule/run-due', {
      method: 'POST',
      bot: true,
      body: {},
    });
    assert.equal(resRunDue.status, 200);
    assert.equal(resRunDue.body.processedCount, 1);
    assert.equal(resRunDue.body.published[0].id, scheduledId);
    assert.ok(
      discordCalls.some((c) => c.url.includes('/pins/999000111222333444') && c.method === 'PUT'),
      'Scheduled broadcast có pinMessage=true phải tự ghim tin nhắn Discord'
    );

    // 4. Toggle Unpin -> Pin
    const resUnpin = await request(`/api/changelogs/${scheduledId}/pin`, { method: 'POST', body: {} });
    assert.equal(resUnpin.status, 200);
    assert.equal(resUnpin.body.pinned, false);
    assert.ok(discordCalls.some((c) => c.url.includes('/pins/999000111222333444') && c.method === 'DELETE'));

    const resPin = await request(`/api/changelogs/${scheduledId}/pin`, { method: 'POST', body: {} });
    assert.equal(resPin.status, 200);
    assert.equal(resPin.body.pinned, true);

    // 5. GET /api/changelogs/stats trừ reaction của Bot (me: true) -> likes = 7, dislikes = 1
    const resStats = await request('/api/changelogs/stats');
    assert.equal(resStats.status, 200);
    assert.equal(resStats.body.data.totals.published, 1);
    assert.equal(resStats.body.data.recentFeedback[0].likes, 7);
    assert.equal(resStats.body.data.recentFeedback[0].dislikes, 1);
    assert.equal(resStats.body.data.recentFeedback[0].approvalRate, 88);
  } finally {
    global.fetch = originalFetch;
    process.env.BOT_TOKEN = originalToken;
  }
});

test('Changelog Studio v4 API: bảo toàn tag Cụm, ?reactions=true, reschedule và publish-now', async () => {
  const originalFetch = global.fetch;
  const originalToken = process.env.BOT_TOKEN;
  process.env.BOT_TOKEN = 'dummy-bot-token-v4-test';

  global.fetch = async (url, init = {}) => {
    const targetUrl = String(url);
    if (!targetUrl.includes('discord.com/api')) {
      return originalFetch(url, init);
    }
    const method = (init.method || 'GET').toUpperCase();
    if (targetUrl.includes('/messages/999000111222333777') && method === 'GET') {
      return new Response(
        JSON.stringify({
          id: '999000111222333777',
          reactions: [
            { emoji: { name: '👍' }, count: 11, me: true },
            { emoji: { name: '👎' }, count: 3, me: true },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (targetUrl.includes('/messages') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: '999000111222333777', channel_id: '123456789012345678' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    // 1. Tạo draft với tag Cụm: Skyblock
    const draftRes = await request('/api/changelogs', {
      method: 'POST',
      body: {
        version: 'v9.4.0',
        title: '[Skyblock] Cân bằng Dungeon',
        category: 'BALANCE',
        content: '- Giảm giáp Boss',
        tags: ['Cụm: Skyblock'],
      },
    });
    assert.equal(draftRes.status, 201);
    const sourceId = draftRes.body.data.id;

    // 2. Hẹn giờ phát sóng từ sourceIds -> giữ tag Cụm: Skyblock
    const future1 = new Date(Date.now() + 300_000).toISOString();
    const schedRes = await request('/api/changelogs/schedule-broadcast', {
      method: 'POST',
      body: {
        version: 'v9.4.0',
        title: '[Skyblock] Cân bằng Dungeon',
        category: 'BALANCE',
        content: '- Giảm giáp Boss',
        discordChannelId: '123456789012345678',
        scheduledAt: future1,
        sourceIds: [sourceId],
      },
    });
    assert.equal(schedRes.status, 201);
    const schedId = schedRes.body.data.id;
    const schedTags = JSON.parse(schedRes.body.data.tags || '[]');
    assert.ok(schedTags.includes('Cụm: Skyblock'), 'schedule-broadcast phải bảo toàn tag Cụm: Skyblock');

    // 3. Reschedule cập nhật thời gian mới & giữ nguyên Cụm
    const future2 = new Date(Date.now() + 900_000).toISOString();
    const reschedRes = await request(`/api/changelogs/${schedId}/reschedule`, {
      method: 'POST',
      body: { scheduledAt: future2 },
    });
    assert.equal(reschedRes.status, 200);
    assert.equal(reschedRes.body.scheduledAt, future2);

    // 4. Publish-now phát sóng ngay bản tin SCHEDULED & bảo toàn Cụm
    const pubNowRes = await request(`/api/changelogs/${schedId}/publish-now`, {
      method: 'POST',
      body: {},
    });
    assert.equal(pubNowRes.status, 200);
    assert.equal(pubNowRes.body.data.status, 'PUBLISHED');
    assert.equal(pubNowRes.body.data.discordMessageId, '999000111222333777');
    const pubTags = JSON.parse(pubNowRes.body.data.tags || '[]');
    assert.ok(pubTags.includes('Cụm: Skyblock'), 'publish-now phải giữ nguyên tag Cụm: Skyblock');

    // 5. GET /api/changelogs/:id?reactions=true trả về live reactions đã trừ Bot
    const detailRes = await request(`/api/changelogs/${schedId}?reactions=true`);
    assert.equal(detailRes.status, 200);
    assert.deepEqual(detailRes.body.data.reactions, {
      likes: 10,
      dislikes: 2,
      approvalRate: 83,
    });
  } finally {
    global.fetch = originalFetch;
    process.env.BOT_TOKEN = originalToken;
  }
});

test('Changelog @Cá Con mention: mặc định tag <@&1390328557066256455>, chuẩn hóa @Cá Con, tắt với none/rỗng và giữ khi Live Edit', async () => {
  const originalFetch = global.fetch;
  const originalToken = process.env.BOT_TOKEN;
  process.env.BOT_TOKEN = 'mock-bot-token-cacon-test';

  const caConMention = '<@&1390328557066256455>';
  const discordRequests = [];
  let seq = 0;

  global.fetch = async (url, init = {}) => {
    const strUrl = String(url);
    if (!strUrl.startsWith('https://discord.com/api/')) {
      return originalFetch(url, init);
    }
    const method = (init.method || 'GET').toUpperCase();
    const parsedBody = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
    discordRequests.push({ url: strUrl, method, body: parsedBody });

    if (strUrl.endsWith('/messages') && method === 'POST') {
      seq += 1;
      return new Response(JSON.stringify({ id: `88800000000000000${seq}` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (strUrl.includes('/messages/') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: '888000000000000001' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (strUrl.includes('/reactions/') && method === 'PUT') {
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    // 1. Broadcast không truyền mentionText -> mặc định ping <@&1390328557066256455> (@Cá Con)
    const defaultBroadcast = await request('/api/changelogs/broadcast', {
      method: 'POST',
      body: {
        version: 'v26.11.15',
        title: '[Skyblock] Cập nhật Cá Con',
        category: 'FEATURE',
        content: '- Thêm sự kiện câu cá mới',
        discordChannelId: '123456789012345678',
      },
    });
    assert.equal(defaultBroadcast.status, 201);
    const defaultPost = discordRequests.find((r) => r.method === 'POST' && r.url.endsWith('/messages'));
    assert.ok(defaultPost);
    assert.equal(defaultPost.body.content, caConMention);
    assert.deepEqual(defaultPost.body.allowed_mentions, {
      parse: [],
      roles: ['1390328557066256455'],
    });
    const publishedId = defaultBroadcast.body.data.id;

    // 2. Live Edit PATCH bài vừa đăng không truyền mentionText -> giữ content nhưng allowed_mentions rỗng (không ping lặp)
    const liveEditRes = await request('/api/changelogs/broadcast', {
      method: 'POST',
      body: {
        changelogId: publishedId,
        editExistingMessage: true,
        version: 'v26.11.15',
        title: '[Skyblock] Cập nhật Cá Con (Đã sửa)',
        category: 'FEATURE',
        content: '- Đã cập nhật lại mô tả sự kiện câu cá',
        discordChannelId: '123456789012345678',
      },
    });
    assert.equal(liveEditRes.status, 200);
    const patchCall = discordRequests.find((r) => r.method === 'PATCH');
    assert.ok(patchCall);
    assert.equal(patchCall.body.content, caConMention);
    assert.deepEqual(patchCall.body.allowed_mentions, { parse: [] });

    // 3. Truyền dạng chữ "@Cá Con" -> tự động đổi sang <@&1390328557066256455>
    discordRequests.length = 0;
    const typedBroadcast = await request('/api/changelogs/broadcast', {
      method: 'POST',
      body: {
        version: 'v26.11.16',
        title: '[SMP] Ping dạng chữ @Cá Con',
        category: 'EVENT',
        content: '- Thông báo giải đấu cuối tuần',
        discordChannelId: '123456789012345678',
        mentionText: '@Cá Con',
      },
    });
    assert.equal(typedBroadcast.status, 201);
    const typedPost = discordRequests.find((r) => r.method === 'POST' && r.url.endsWith('/messages'));
    assert.equal(typedPost.body.content, caConMention);
    assert.deepEqual(typedPost.body.allowed_mentions, {
      parse: [],
      roles: ['1390328557066256455'],
    });

    // 4. Truyền mentionText: 'none' và '' -> không ping (không có content, allowed_mentions.parse: [])
    for (const offValue of ['none', '']) {
      discordRequests.length = 0;
      const mutedRes = await request('/api/changelogs/broadcast', {
        method: 'POST',
        body: {
          version: 'v26.11.17',
          title: '[SMP] Không ping',
          category: 'BUGFIX',
          content: '- Sửa lỗi nhỏ im lặng',
          discordChannelId: '123456789012345678',
          mentionText: offValue,
        },
      });
      assert.equal(mutedRes.status, 201);
      const mutedPost = discordRequests.find((r) => r.method === 'POST' && r.url.endsWith('/messages'));
      assert.equal(mutedPost.body.content, undefined);
      assert.deepEqual(mutedPost.body.allowed_mentions, { parse: [] });
    }

    // 5. POST /api/changelogs/:id/publish không truyền mentionText -> mặc định ping <@&1390328557066256455>
    discordRequests.length = 0;
    const createdDraft = await request('/api/changelogs', {
      method: 'POST',
      body: {
        version: 'v26.11.18',
        title: '[Survival] Publish trực tiếp',
        category: 'FEATURE',
        content: '- Nội dung publish',
      },
    });
    const pubDirect = await request(`/api/changelogs/${createdDraft.body.id}/publish`, {
      method: 'POST',
      body: { discordChannelId: '123456789012345678' },
    });
    assert.equal(pubDirect.status, 200);
    const pubPost = discordRequests.find((r) => r.method === 'POST' && r.url.endsWith('/messages'));
    assert.equal(pubPost.body.content, caConMention);
    assert.deepEqual(pubPost.body.allowed_mentions, {
      parse: [],
      roles: ['1390328557066256455'],
    });

    // 6. Hẹn giờ schedule-broadcast không truyền mentionText -> run-due phát với <@&1390328557066256455>
    discordRequests.length = 0;
    const futureIso = new Date(Date.now() + 180_000).toISOString();
    const schedRes = await request('/api/changelogs/schedule-broadcast', {
      method: 'POST',
      body: {
        version: 'v26.11.19',
        title: '[SMP] Bản tin hẹn giờ mặc định ping Cá Con',
        category: 'EVENT',
        content: '- Tự động ping Cá Con đúng giờ',
        discordChannelId: '123456789012345678',
        scheduledAt: futureIso,
      },
    });
    assert.equal(schedRes.status, 201);
    const schedId = schedRes.body.data.id;
    const pastIso = new Date(Date.now() - 5_000).toISOString();
    const schedTags = JSON.parse(schedRes.body.data.tags || '[]').map((t) => {
      if (!String(t).startsWith('sched:')) return t;
      const meta = JSON.parse(String(t).slice('sched:'.length));
      return `sched:${JSON.stringify({ ...meta, scheduledAt: pastIso })}`;
    });
    await db.changelog.update({
      where: { id: schedId },
      data: { tags: JSON.stringify(schedTags) },
    });

    const dueRes = await request('/api/changelogs/schedule/run-due', {
      method: 'POST',
      bot: true,
      body: {},
    });
    assert.equal(dueRes.status, 200);
    assert.equal(dueRes.body.processedCount, 1);
    const schedPost = discordRequests.find((r) => r.method === 'POST' && r.url.endsWith('/messages'));
    assert.ok(schedPost);
    assert.equal(schedPost.body.content, caConMention);
    assert.deepEqual(schedPost.body.allowed_mentions, {
      parse: [],
      roles: ['1390328557066256455'],
    });
  } finally {
    global.fetch = originalFetch;
    process.env.BOT_TOKEN = originalToken;
  }
});

test('buildDiscordChangelogEmbedPayload & broadcast tự động loại bỏ #### không hợp lệ trên Discord', async () => {
  const { buildDiscordChangelogEmbedPayload } = await import('../src/api/controllers/changelogsController.js');

  const payload = buildDiscordChangelogEmbedPayload({
    version: 'v26.11.30',
    title: 'Tổng Hợp Cập Nhật Các Cụm',
    category: 'FEATURE',
    summary: 'Tổng hợp 2 cụm máy chủ',
    content: [
      '### 🌐 Cụm: BoxPvP',
      '#### 🔹 [BoxPvP] Sửa dame (v26.11.30)',
      '• Sửa lỗi bug dame qua Skills',
      '##### Ghi chú nhỏ',
      '• Đã cân bằng lại sát thương',
      '```md',
      '#### Giữ nguyên trong code block',
      '```',
    ].join('\n'),
  });

  const desc = payload.embeds[0].description;
  const outsideCode = desc.replace(/```[\s\S]*?```/g, '');
  assert.match(desc, /### 🌐 Cụm: BoxPvP/);
  assert.match(desc, /🔹 \*\*\[BoxPvP\] Sửa dame\*\* \(v26\.11\.30\)/);
  assert.match(desc, /\*\*Ghi chú nhỏ\*\*/);
  assert.doesNotMatch(outsideCode, /^#{4,}\s+/m);
  assert.match(desc, /```md\n#### Giữ nguyên trong code block\n```/);
});



