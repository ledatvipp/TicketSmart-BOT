// Kiểm thử toàn diện: Sao lưu & Khôi phục (Guild + Bot + SQLite), Tự động Remap ID,
// Bảo vệ kênh Ticket đang mở, Ghim bảo vệ, Import/Export SHA-256 và Lá chắn Anti-Nuke.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const guildId = '999000000000000001';
const adminId = '200000000000000011';
const modId = '200000000000000012';
const rogueAdminId = '200000000000000099';
const ownerId = '200000000000000000';
const botSecret = 'test-backups-bot-secret-0123456789abcdef';
const jwtSecret = 'backups-jwt-test-secret-with-at-least-32-chars';

let tempDir;
let db;
let server;
let origin;
let adminToken;
let modToken;
let backupService;
let guildBackupRestore;
let antiNukeService;
const createdBackupIds = [];

async function replayMigrations(dbPath) {
  const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationsDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  const { DatabaseSync } = await import('node:sqlite');
  const connection = new DatabaseSync(dbPath);
  try {
    connection.exec('PRAGMA foreign_keys=ON');
    for (const entry of entries) {
      connection.exec(await readFile(new URL(`${entry.name}/migration.sql`, migrationsDir), 'utf8'));
    }
  } finally {
    connection.close();
  }
}

async function call(path, { method = 'GET', body, token, headers = {} } = {}) {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: response.status, body: json, headers: response.headers };
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'backups-test-'));
  const databasePath = join(tempDir, 'backups.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = jwtSecret;
  process.env.BOT_API_SECRET = botSecret;
  process.env.GUILD_ID = guildId;
  process.env.NODE_ENV = 'test';
  process.env.BOT_TOKEN = process.env.BOT_TOKEN || 'test-backups-mock-bot-token';
  delete process.env.BOT_API_ALLOWED_IPS;

  ({ prisma: db } = await import('../src/lib/db.js'));
  await db.$connect();

  for (const [discordId, username, role] of [
    [adminId, 'BackupAdmin', 'ADMIN'],
    [modId, 'BackupMod', 'MOD'],
  ]) {
    await db.staff.upsert({ where: { discordId }, create: { discordId, username, role }, update: { role } });
  }

  const { generateAccessToken } = await import('../src/api/middleware/auth.js');
  adminToken = generateAccessToken({ discordId: adminId });
  modToken = generateAccessToken({ discordId: modId });

  backupService = await import('../src/services/backupService.js');
  guildBackupRestore = await import('../src/services/guildBackupRestore.js');
  antiNukeService = await import('../src/services/antiNukeService.js');

  const { default: backupsRouter } = await import('../src/api/routes/backups.js');
  const { apiErrorHandler } = await import('../src/api/middleware/security.js');

  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api/backups', backupsRouter);
  app.use(apiErrorHandler);

  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  for (const id of createdBackupIds) {
    await backupService?.removeBackupById(id, { forceUnpinned: true, db }).catch(() => {});
  }
  await new Promise((resolve) => server?.close(resolve));
  await db?.$disconnect();
  delete process.env.BOT_TOKEN;
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

test('Phân quyền API /api/backups: chặn MOD (403), cho phép ADMIN và Bot Secret (200)', async () => {
  const denied = await call('/api/backups/overview', { token: modToken });
  assert.equal(denied.status, 403);

  const allowedAdmin = await call('/api/backups/overview', { token: adminToken });
  assert.equal(allowedAdmin.status, 200);
  assert.equal(allowedAdmin.body.success, true);

  const allowedBot = await call('/api/backups/overview', {
    headers: { 'X-Bot-Secret': botSecret },
  });
  assert.equal(allowedBot.status, 200);
});

test('Sao lưu & Khôi phục Bot + SQLite Snapshot: khôi phục cấu hình bị phá mà vẫn giữ nguyên Ticket đang mở', async () => {
  // 1. Tạo dữ liệu cấu hình chuẩn ban đầu
  await db.guildConfig.upsert({
    where: { guildId },
    create: {
      guildId,
      embedTitle: 'Hệ Thống Hỗ Trợ Chính Thức',
      embedChannelId: '111111111111111101',
      logChannelId: '111111111111111102',
      staffRoleId: '222222222222222201',
    },
    update: {
      embedTitle: 'Hệ Thống Hỗ Trợ Chính Thức',
      embedChannelId: '111111111111111101',
      logChannelId: '111111111111111102',
      staffRoleId: '222222222222222201',
    },
  });

  await db.cluster.upsert({
    where: { key: 'survival' },
    create: {
      key: 'survival',
      name: 'Cụm Survival',
      discordCategoryId: '333333333333333301',
      staffRoleIds: '222222222222222201',
    },
    update: {},
  });

  const option = await db.option.create({
    data: {
      name: 'Hỗ trợ Nạp thẻ',
      discordCategoryId: '333333333333333301',
      allowedStaffRoles: '222222222222222201',
      pingStaff: '<@&222222222222222201>',
    },
  });

  await db.faq.create({
    data: {
      id: 'faq_napthe_1',
      title: 'Hướng dẫn nạp thẻ',
      keywords: 'nap,the',
      content: 'Nội dung hướng dẫn chuẩn.',
    },
  });

  // Tạo 1 ticket đang mở của thành viên
  const openTicket = await db.ticket.create({
    data: {
      ticketNum: 101,
      optionId: option.id,
      type: option.name,
      creatorId: '555555555555555555',
      creatorName: 'PlayerOne',
      status: 'open',
      channelId: '444444444444444401',
    },
  });

  // 2. Chụp bản sao lưu BOT kèm SQLite Snapshot
  const createRes = await call('/api/backups', {
    method: 'POST',
    token: adminToken,
    body: {
      kind: 'BOT',
      name: 'Backup Bot Chuẩn v1',
      pinned: true,
      includeSqlite: true,
    },
  });
  assert.equal(createRes.status, 201);
  const backup = createRes.body.data;
  createdBackupIds.push(backup.id);
  assert.equal(backup.pinned, true);
  assert.equal(backup.hasSqliteFile, true);

  // 3. Giả lập kẻ phá hoại sửa hỏng GuildConfig và xóa FAQ
  await db.guildConfig.update({
    where: { guildId },
    data: { embedTitle: 'HACKED SERVER', logChannelId: null },
  });
  await db.faq.delete({ where: { id: 'faq_napthe_1' } });

  // Kiểm tra API Diff phát hiện thay đổi
  const detailRes = await call(`/api/backups/${backup.id}`, { token: adminToken });
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.body.data.diff.bot.hasChanges, true);
  assert.equal(detailRes.body.data.diff.bot.summary.configChanged, true);
  assert.equal(detailRes.body.data.diff.bot.summary.faqsDiff, 1);

  // 4. Thực thi Restore từ bản sao lưu
  const restoreRes = await call(`/api/backups/${backup.id}/restore`, {
    method: 'POST',
    token: adminToken,
    body: {
      target: 'BOT',
      createPreBackup: false,
    },
  });
  assert.equal(restoreRes.status, 200);

  // 5. Xác minh cấu hình và FAQ đã quay về nguyên trạng, và Ticket đang mở vẫn còn nguyên
  const restoredCfg = await db.guildConfig.findUnique({ where: { guildId } });
  assert.equal(restoredCfg.embedTitle, 'Hệ Thống Hỗ Trợ Chính Thức');
  assert.equal(restoredCfg.logChannelId, '111111111111111102');

  const restoredFaq = await db.faq.findUnique({ where: { id: 'faq_napthe_1' } });
  assert.ok(restoredFaq);
  assert.equal(restoredFaq.title, 'Hướng dẫn nạp thẻ');

  const survivingTicket = await db.ticket.findUnique({ where: { id: openTicket.id } });
  assert.ok(survivingTicket);
  assert.equal(survivingTicket.status, 'open');
  assert.equal(survivingTicket.channelId, '444444444444444401');
});

test('Khôi phục Guild + Bảo vệ kênh Ticket đang mở + Tự động Remap ID Discord mới vào Bot', async () => {
  // 1. Tạo dữ liệu cấu trúc Guild chuẩn trước khi bị phá
  const cleanGuildRaw = {
    guild: {
      id: guildId,
      name: 'SkyNet Official Server',
      verification_level: 2,
      explicit_content_filter: 2,
    },
    roles: [
      { id: guildId, name: '@everyone', permissions: '104324673', position: 0 },
      { id: '222222222222222201', name: 'Support Staff', color: 3447003, hoist: true, mentionable: true, permissions: '8', position: 5 },
    ],
    channels: [
      {
        id: '333333333333333301',
        name: 'KHU VỰC HỖ TRỢ',
        type: 4, // Category
        position: 1,
        permission_overwrites: [
          { id: '222222222222222201', type: 0, allow: '3072', deny: '0' },
        ],
      },
      {
        id: '111111111111111101',
        name: 'tạo-ticket',
        type: 0, // Text
        parent_id: '333333333333333301',
        position: 1,
        topic: 'Kênh tạo ticket chính thức',
        rate_limit_per_user: 5,
        permission_overwrites: [
          { id: guildId, type: 0, allow: '1024', deny: '2048' },
          { id: '222222222222222201', type: 0, allow: '3072', deny: '0' },
        ],
      },
      {
        id: '111111111111111102',
        name: 'nhật-ký-log',
        type: 0,
        parent_id: '333333333333333301',
        position: 2,
        permission_overwrites: [],
      },
    ],
    emojis: [],
  };

  const guildSnapshot = guildBackupRestore.normalizeGuildSnapshotData(cleanGuildRaw);
  const fullBackup = await backupService.createBackup({
    guildId,
    kind: 'FULL',
    name: 'Full Snapshot Trước Khi Bị Nuke',
    includeSqlite: false,
    liveGuildState: guildSnapshot,
    db,
  });
  createdBackupIds.push(fullBackup.id);

  // 2. Giả lập trạng thái Guild sau khi bị Hacker Nuke:
  // - Đổi tên Server thành "NUKED BY HACKER"
  // - Xóa mất role "Support Staff" (222222222222222201)
  // - Xóa mất category "KHU VỰC HỖ TRỢ" (333333333333333301) và kênh "tạo-ticket" (111111111111111101)
  // - Tạo kênh rác "hacked-by-xyz" (888888888888888899)
  // - Nhưng vẫn đang có 1 kênh Ticket đang mở của thành viên: "ticket-0101" (444444444444444401)
  const nukedGuildState = guildBackupRestore.normalizeGuildSnapshotData({
    guild: { id: guildId, name: 'NUKED BY HACKER', verification_level: 0, explicit_content_filter: 0 },
    roles: [
      { id: guildId, name: '@everyone', permissions: '104324673', position: 0 },
    ],
    channels: [
      { id: '111111111111111102', name: 'nhật-ký-log-bị-đổi-tên', type: 0, parent_id: null, position: 1, permission_overwrites: [] },
      { id: '888888888888888899', name: 'hacked-by-xyz', type: 0, parent_id: null, position: 2, permission_overwrites: [] },
      { id: '444444444444444401', name: 'ticket-0101', type: 0, parent_id: null, position: 3, topic: 'Ticket #101', permission_overwrites: [] },
    ],
    emojis: [],
  });

  const protectedIds = await backupService.getProtectedTicketChannelIds({ db });
  const diff = guildBackupRestore.computeGuildDiff(guildSnapshot, nukedGuildState, { protectedChannelIds: protectedIds });
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.summary.missingRoles, 1);
  assert.equal(diff.summary.missingCategories, 1);
  assert.equal(diff.summary.missingChannels, 1); // tạo-ticket
  assert.equal(diff.summary.extraChannels, 1); // chỉ tính "hacked-by-xyz", không tính "ticket-0101"!

  // 3. Tạo mock Discord REST API fetcher để kiểm tra quá trình Restore FULL_SYNC và Remap ID
  const apiCalls = [];
  const mockFetcher = async (url, options = {}) => {
    const method = options.method || 'GET';
    const path = url.replace('https://discord.com/api/v10', '');
    const body = options.body ? JSON.parse(options.body) : null;
    apiCalls.push({ method, path, body });

    if (method === 'POST' && path === `/guilds/${guildId}/roles`) {
      return new Response(JSON.stringify({ id: '222222222222222999', name: body.name }), { status: 200 });
    }
    if (method === 'POST' && path === `/guilds/${guildId}/channels`) {
      if (body.type === 4) {
        return new Response(JSON.stringify({ id: '333333333333333999', name: body.name, type: 4 }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: '111111111111111999', name: body.name, type: body.type }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const restoreLog = await backupService.restoreBackup(fullBackup.id, {
    target: 'GUILD',
    guildMode: 'FULL_SYNC',
    autoRemapIds: true,
    createPreBackup: false,
    liveGuildState: nukedGuildState,
    fetcher: mockFetcher,
    db,
  });

  assert.equal(restoreLog.status, 'COMPLETED');
  assert.equal(restoreLog.report.guild.rolesCreated, 1);
  assert.equal(restoreLog.report.guild.categoriesCreated, 1);
  assert.equal(restoreLog.report.guild.channelsCreated, 1);
  assert.equal(restoreLog.report.guild.extraChannelsDeleted, 1); // Đã xóa kênh rác hacked-by-xyz
  assert.equal(restoreLog.report.guild.protectedTicketChannelsSkipped, 1); // Bảo vệ kênh ticket-0101

  // Đảm bảo kênh ticket-0101 (444444444444444401) KHÔNG BAO GIỜ bị gọi lệnh DELETE
  assert.equal(apiCalls.some((c) => c.method === 'DELETE' && c.path === '/channels/444444444444444401'), false);
  // Kênh rác hacked-by-xyz (888888888888888899) đã bị DELETE
  assert.equal(apiCalls.some((c) => c.method === 'DELETE' && c.path === '/channels/888888888888888899'), true);

  // 4. Kiểm tra Tự động Remap ID mới vào GuildConfig, Cluster, Option
  assert.equal(restoreLog.remappedIds.roles['222222222222222201'], '222222222222222999');
  assert.equal(restoreLog.remappedIds.categories['333333333333333301'], '333333333333333999');
  assert.equal(restoreLog.remappedIds.channels['111111111111111101'], '111111111111111999');
  assert.ok(restoreLog.report.remap.totalReferencesUpdated >= 6);

  const updatedCfg = await db.guildConfig.findUnique({ where: { guildId } });
  assert.equal(updatedCfg.embedChannelId, '111111111111111999');
  assert.equal(updatedCfg.staffRoleId, '222222222222222999');

  const updatedCluster = await db.cluster.findUnique({ where: { key: 'survival' } });
  assert.equal(updatedCluster.discordCategoryId, '333333333333333999');
  assert.equal(updatedCluster.staffRoleIds, '222222222222222999');
});

test('Ghim bảo vệ (Pin), Xuất/Nhập JSON và kiểm tra toàn vẹn SHA-256 Checksum', async () => {
  const bkp = await backupService.createBackup({
    guildId,
    kind: 'BOT',
    name: 'Backup Đã Ghim',
    pinned: true,
    includeSqlite: false,
    db,
  });
  createdBackupIds.push(bkp.id);

  // 1. Không cho phép xóa khi đang ghim (409 BACKUP_PINNED)
  const delPinned = await call(`/api/backups/${bkp.id}`, { method: 'DELETE', token: adminToken });
  assert.equal(delPinned.status, 409);
  assert.equal(delPinned.body.code, 'BACKUP_PINNED');

  // 2. Xuất file JSON và nhập lại thành bản sao lưu mới
  const expRes = await call(`/api/backups/${bkp.id}/export?format=json`, { token: adminToken });
  assert.equal(expRes.status, 200);
  assert.equal(expRes.body.checksum, bkp.checksum);

  const impRes = await call('/api/backups/import', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'Bản sao lưu Nhập từ JSON',
      pinned: false,
      data: expRes.body,
    },
  });
  assert.equal(impRes.status, 201);
  createdBackupIds.push(impRes.body.data.id);

  // 3. Từ chối nhập nếu dữ liệu bị chỉnh sửa trái phép (sai lệch SHA-256 checksum)
  const tampered = {
    ...expRes.body,
    payload: { ...expRes.body.payload, guildId: 'tampered_guild' },
  };
  const badImp = await call('/api/backups/import', {
    method: 'POST',
    token: adminToken,
    body: { data: tampered },
  });
  assert.equal(badImp.status, 400);

  // 4. Bỏ ghim rồi xóa thành công
  const unpinRes = await call(`/api/backups/${bkp.id}/pin`, {
    method: 'PATCH',
    token: adminToken,
    body: { pinned: false },
  });
  assert.equal(unpinRes.status, 200);
  assert.equal(unpinRes.body.data.pinned, false);

  const delOk = await call(`/api/backups/${bkp.id}`, { method: 'DELETE', token: adminToken });
  assert.equal(delOk.status, 200);
});

test('Lá chắn Anti-Nuke: miễn trừ Owner/Whitelist, kích hoạt khi vượt ngưỡng xóa kênh và tự động ghim Backup sạch', async () => {
  antiNukeService.resetAntiNukeState();

  const policy = {
    antiNukeEnabled: true,
    antiNukeMaxChannelDelete: 3,
    antiNukeMaxRoleDelete: 3,
    antiNukeMaxBanKick: 5,
    antiNukeWindowSeconds: 30,
    antiNukeAction: 'QUARANTINE',
    whitelistedUserIds: [adminId],
  };

  // 1. Guild Owner và Whitelisted Admin không bao giờ bị chặn
  for (let i = 0; i < 5; i++) {
    const ownerEval = antiNukeService.evaluateAntiNukeActivity({
      guildId,
      executorId: ownerId,
      guildOwnerId: ownerId,
      category: 'channel_delete',
      policy,
    });
    assert.equal(ownerEval.triggered, false);

    const wlEval = antiNukeService.evaluateAntiNukeActivity({
      guildId,
      executorId: adminId,
      guildOwnerId: ownerId,
      category: 'channel_delete',
      policy,
    });
    assert.equal(wlEval.triggered, false);
  }

  // 2. Một Admin bị chiếm quyền (rogueAdminId) xóa 3 kênh liên tiếp trong 30s -> Kích hoạt Anti-Nuke ở lần thứ 3
  const step1 = antiNukeService.evaluateAntiNukeActivity({
    guildId,
    executorId: rogueAdminId,
    guildOwnerId: ownerId,
    category: 'channel_delete',
    policy,
  });
  assert.equal(step1.triggered, false);

  const step2 = antiNukeService.evaluateAntiNukeActivity({
    guildId,
    executorId: rogueAdminId,
    guildOwnerId: ownerId,
    category: 'channel_delete',
    policy,
  });
  assert.equal(step2.triggered, false);

  const step3 = antiNukeService.evaluateAntiNukeActivity({
    guildId,
    executorId: rogueAdminId,
    guildOwnerId: ownerId,
    category: 'channel_delete',
    policy,
  });
  assert.equal(step3.triggered, true);
  assert.equal(step3.count, 3);
  assert.equal(step3.action, 'QUARANTINE');

  // 3. Khi Bot báo cáo sự cố Anti-Nuke về API -> Tự động ghim bản backup sạch gần nhất và tạo SecurityEvent critical
  const incidentRes = await call('/api/backups/anti-nuke/incident', {
    method: 'POST',
    headers: { 'X-Bot-Secret': botSecret },
    body: {
      guildId,
      executorId: rogueAdminId,
      executorTag: 'RogueAdmin#0001',
      category: 'channel_delete',
      count: 3,
      threshold: 3,
      quarantined: true,
    },
  });
  assert.equal(incidentRes.status, 200);
  assert.ok(incidentRes.body.data.pinnedBackup);
  assert.equal(incidentRes.body.data.pinnedBackup.pinned, true);

  const secEvent = await db.securityEvent.findFirst({
    where: { type: 'anti_nuke.triggered', actorId: rogueAdminId },
    orderBy: { createdAt: 'desc' },
  });
  assert.ok(secEvent);
  assert.equal(secEvent.severity, 'critical');
});


test('Pillar 2: captureBotSnapshot bỏ vector embedding & compactBloatedBackupPayloads thu gọn payload mà vẫn giữ nguyên SHA-256 restore', async () => {
  const {
    compactBloatedBackupPayloads,
    captureBotSnapshot,
    restoreBackup,
    computeChecksum,
  } = await import('../src/services/backupService.js');

  const testGuildId = `guild_p2_${Date.now()}`;
  const testSlug = `p2-no-embedding-${Date.now()}`;
  const bloatSlug = `p2-bloat-restore-${Date.now()}`;
  let createdBackupId = null;

  try {
    await db.guildConfig.upsert({
      where: { guildId: testGuildId },
      create: { guildId: testGuildId },
      update: {},
    });

    await db.knowledgeArticle.create({
      data: {
        slug: testSlug,
        title: 'Hướng dẫn dùng lệnh /spawn',
        content: 'Gõ /spawn để quay về khu vực trung tâm.',
        clusterKeys: '*',
        embedding: JSON.stringify(new Array(256).fill(0.123456)),
        embeddingModel: 'text-embedding-3-small',
        embeddingHash: 'hash-123',
        embeddingUpdatedAt: new Date(),
      },
    });

    const snapshot = await captureBotSnapshot(testGuildId, { db });
    const capturedArticle = snapshot.knowledgeArticles.find((item) => item.slug === testSlug);
    assert.ok(capturedArticle, 'Snapshot phải chứa bài viết vừa tạo');
    assert.equal('embedding' in capturedArticle, false, 'Snapshot không được chứa vector embedding');
    assert.equal('embeddingModel' in capturedArticle, false, 'Snapshot không được chứa embeddingModel');
    assert.equal('embeddingHash' in capturedArticle, false, 'Snapshot không được chứa embeddingHash');
    assert.equal('embeddingUpdatedAt' in capturedArticle, false, 'Snapshot không được chứa embeddingUpdatedAt');
    assert.equal(JSON.stringify(snapshot).includes('0.123456'), false);

    const bloatedPayloadObj = {
      schemaVersion: 1,
      bot: {
        knowledgeArticles: [
          {
            id: `kb_bloat_${Date.now()}`,
            slug: bloatSlug,
            title: 'Bài viết test nén payload',
            summary: 'Tóm tắt ngắn',
            content: 'Nội dung test vẫn phải khôi phục nguyên vẹn sau khi stripped embedding.',
            clusterKeys: '*',
            keywords: 'test,backup',
            actions: '[]',
            enabled: true,
            status: 'PUBLISHED',
            visibility: 'PUBLIC',
            embedding: JSON.stringify(new Array(1500).fill(0.987654321)),
            embeddingModel: 'text-embedding-3-large',
            embeddingHash: 'deadbeef',
            embeddingUpdatedAt: new Date().toISOString(),
          },
        ],
      },
    };
    const bloatedRaw = JSON.stringify(bloatedPayloadObj);
    const bloatedBackup = await db.systemBackup.create({
      data: {
        guildId: testGuildId,
        kind: 'BOT',
        trigger: 'SCHEDULED',
        name: 'Bloated Vector Backup Test',
        status: 'COMPLETED',
        checksum: computeChecksum(bloatedRaw),
        sizeBytes: Buffer.byteLength(bloatedRaw, 'utf8'),
        summary: JSON.stringify({ counts: { knowledgeArticles: 1 } }),
        payload: bloatedRaw,
        creatorId: 'test-admin',
        creatorName: 'TestAdmin',
      },
    });
    createdBackupId = bloatedBackup.id;
    createdBackupIds.push(createdBackupId);

    const compactedCount = await compactBloatedBackupPayloads({ db, minPayloadLength: 5_000 });
    assert.ok(compactedCount >= 1, 'Phải nén ít nhất 1 bản sao lưu phình to');

    const refreshed = await db.systemBackup.findUnique({ where: { id: createdBackupId } });
    assert.ok(refreshed.sizeBytes < bloatedRaw.length * 0.25, 'sizeBytes phải giảm mạnh sau khi cắt vector');
    assert.equal(refreshed.checksum, computeChecksum(refreshed.payload), 'Checksum SHA-256 phải được tính lại chuẩn');
    const parsedRefreshed = JSON.parse(refreshed.payload);
    assert.equal(parsedRefreshed.bot.knowledgeArticles[0].embedding, undefined);

    await restoreBackup(createdBackupId, {
      mode: 'SAFE_MERGE',
      target: 'BOT',
      createPreBackup: false,
      actorId: 'test-admin',
      actorName: 'TestAdmin',
      db,
    });

    const restoredArticle = await db.knowledgeArticle.findUnique({ where: { slug: bloatSlug } });
    assert.ok(restoredArticle, 'Phải khôi phục thành công bài viết từ bản sao lưu đã nén');
    assert.equal(restoredArticle.content, 'Nội dung test vẫn phải khôi phục nguyên vẹn sau khi stripped embedding.');
  } finally {
    await db.knowledgeArticle.deleteMany({ where: { slug: { in: [testSlug, bloatSlug] } } });
    if (createdBackupId) {
      await db.backupRestoreLog.deleteMany({ where: { backupId: createdBackupId } });
      await db.systemBackup.deleteMany({ where: { id: createdBackupId } });
    }
    await db.guildConfig.deleteMany({ where: { guildId: testGuildId } });
  }
});

test('Pillar 2B: dedupeSlaBreachAuditLogs dọn log SLA trùng & optimizeAndCheckpointDb chuyển auto_vacuum 0 -> 2 trên pool nhiều kết nối', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { readFileSync, statSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');
  const { PrismaClient } = await import('../src/generated/client/index.js');
  const { optimizeAndCheckpointDb } = await import('../src/lib/db.js');
  const { dedupeSlaBreachAuditLogs } = await import('../src/lib/housekeeping.js');

  const workDir = await mkdtemp(join(tmpdir(), 'p2-sla-vacuum-'));
  const dbPath = join(workDir, 'sla-vacuum.db');
  const prevUrl = process.env.DATABASE_URL;
  let tempPrisma = null;

  try {
    {
      const conn = new DatabaseSync(dbPath);
      conn.exec(`
        PRAGMA auto_vacuum=NONE;
        PRAGMA journal_mode=WAL;
        CREATE TABLE "AuditLog" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "ticketId" TEXT,
          "actorId" TEXT NOT NULL,
          "actorName" TEXT NOT NULL,
          "actorKind" TEXT NOT NULL DEFAULT 'user',
          "action" TEXT NOT NULL,
          "metadata" TEXT NOT NULL DEFAULT '{}',
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX "AuditLog_ticketId_idx" ON "AuditLog"("ticketId");
        CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");
      `);
      const ins = conn.prepare(`INSERT INTO "AuditLog" ("id", "ticketId", "actorId", "actorName", "actorKind", "action", "metadata") VALUES (?, ?, 'sys', 'SLA', 'system', ?, ?)`);
      const bigMeta = JSON.stringify({ breachType: 'resolution', pad: 'x'.repeat(2500) });
      conn.exec('BEGIN');
      for (let i = 0; i < 600; i += 1) {
        const ticketId = i % 2 === 0 ? 'tkt-sla-A' : 'tkt-sla-B';
        ins.run(`id_sla_${String(i).padStart(4, '0')}`, ticketId, 'ticket.sla.breach', bigMeta);
      }
      ins.run('id_other_1', 'tkt-sla-A', 'config.updated', '{"ok":true}');
      conn.exec('COMMIT');
      conn.close();
    }

    const dbUrl = `file:${dbPath.replaceAll('\\', '/')}`;
    process.env.DATABASE_URL = dbUrl;
    tempPrisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
    await tempPrisma.$connect();

    // Tạo nhiều kết nối đồng thời trong pool giống runtime thật
    await Promise.all([
      tempPrisma.$queryRawUnsafe('PRAGMA auto_vacuum'),
      tempPrisma.$queryRawUnsafe('PRAGMA freelist_count'),
      tempPrisma.$queryRawUnsafe('SELECT COUNT(*) AS c FROM "AuditLog"'),
    ]);

    const sizeBefore = statSync(dbPath).size;
    const headerBefore = readFileSync(dbPath).subarray(0, 100);
    assert.equal(headerBefore.readUInt32BE(52), 0, 'DB mẫu ban đầu phải có auto_vacuum = 0 (NONE)');

    const deleted = await dedupeSlaBreachAuditLogs(tempPrisma);
    assert.equal(deleted, 598, 'Phải xóa đúng 598 bản ghi SLA trùng (giữ 1 mỗi ticketId)');

    const remainingSla = await tempPrisma.$queryRawUnsafe(`SELECT "id", "ticketId" FROM "AuditLog" WHERE "action" = 'ticket.sla.breach' ORDER BY "ticketId"`);
    assert.equal(remainingSla.length, 2);
    const remainingOther = await tempPrisma.$queryRawUnsafe(`SELECT "id" FROM "AuditLog" WHERE "action" = 'config.updated'`);
    assert.equal(remainingOther.length, 1, 'Không được đụng vào các AuditLog không phải SLA');

    await optimizeAndCheckpointDb({ forceVacuum: true, db: tempPrisma });

    const autoVacAfter = await tempPrisma.$queryRawUnsafe('PRAGMA auto_vacuum');
    assert.equal(Number(autoVacAfter?.[0]?.auto_vacuum), 2, 'PRAGMA auto_vacuum phải chuyển từ 0 sang 2 (INCREMENTAL)');

    const headerAfter = readFileSync(dbPath).subarray(0, 100);
    assert.ok(headerAfter.readUInt32BE(52) > 0 && headerAfter.readUInt32BE(64) > 0, 'Header file DB trên đĩa phải phản ánh mode INCREMENTAL (2)');

    const sizeAfter = statSync(dbPath).size;
    assert.ok(sizeAfter < sizeBefore * 0.25, `File DB phải thu nhỏ rõ rệt sau VACUUM (${sizeBefore} -> ${sizeAfter})`);
  } finally {
    process.env.DATABASE_URL = prevUrl;
    if (tempPrisma) await tempPrisma.$disconnect().catch(() => {});
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
});
