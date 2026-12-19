import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { PermissionFlagsBits } from 'discord.js';

import controlCommand from '../src/bot/commands/control.js';
import faqCommand, {
  buildFaqListPresentation,
  buildFaqAdminPresentation,
  handleFaqInteraction,
} from '../src/bot/commands/faq.js';
import {
  buildControlDashboardPresentation,
  buildControlClustersPresentation,
  buildControlOptionsPresentation,
  buildControlConfigPresentation,
  buildControlCannedPresentation,
} from '../src/bot/ui/control-presentation.js';
import {
  handleControlInteraction,
  verifyControlGuildAdmin,
} from '../src/bot/handlers/controlInteractionHandler.js';

const adminId = '100000000000000001';
const botSecret = 'test-control-center-bot-secret';
const testGuildId = '1390328557040828569';

let tempDir;
let databasePath;
let db;
let app;
let server;
let origin;

function assertDiscordPayloadValid(payload, label) {
  assert.ok(Array.isArray(payload.embeds) && payload.embeds.length >= 1, `${label}: missing embeds`);
  const rows = payload.components || [];
  assert.ok(rows.length <= 5, `${label}: too many ActionRows (${rows.length})`);
  const seenIds = new Set();
  for (const row of rows) {
    const json = typeof row.toJSON === 'function' ? row.toJSON() : row;
    const comps = json.components || [];
    assert.ok(comps.length <= 5, `${label}: row has > 5 components (${comps.length})`);
    for (const c of comps) {
      if (c.custom_id) {
        assert.ok(c.custom_id.length <= 100, `${label}: custom_id > 100 chars (${c.custom_id})`);
        assert.equal(seenIds.has(c.custom_id), false, `${label}: duplicate custom_id ${c.custom_id}`);
        seenIds.add(c.custom_id);
      }
      if (c.type === 3) {
        const opts = c.options || [];
        assert.ok(opts.length <= 25, `${label}: SelectMenu has ${opts.length} options > 25`);
        const defaultCount = opts.filter((o) => o.default === true).length;
        assert.ok(defaultCount <= 1, `${label}: SelectMenu has ${defaultCount} default=true options`);
      }
    }
  }
}

function assertModalValid(modal, label) {
  const json = typeof modal.toJSON === 'function' ? modal.toJSON() : modal;
  assert.ok(json.title && json.title.length <= 45, `${label}: modal title exceeds 45 chars: "${json.title}"`);
  assert.ok((json.components || []).length >= 1 && (json.components || []).length <= 5, `${label}: invalid row count`);
  for (const row of json.components || []) {
    for (const input of row.components || []) {
      assert.ok(input.label && input.label.length <= 45, `${label}: input label exceeds 45 chars: "${input.label}"`);
    }
  }
}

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

async function apiReq(path, { method = 'GET', body, secret = botSecret, actor } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (secret) headers['X-Bot-Secret'] = secret;
  if (actor !== undefined) headers['X-Bot-Actor'] = typeof actor === 'string' ? actor : JSON.stringify(actor);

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
  return { status: res.status, body: data };
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'control-center-test-'));
  databasePath = join(tempDir, 'control.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'control-center-jwt-test-secret-32-chars-long';
  process.env.BOT_API_SECRET = botSecret;
  process.env.GUILD_ID = testGuildId;
  process.env.NODE_ENV = 'test';

  const { prisma } = await import('../src/lib/db.js');
  db = prisma;
  await db.$connect();

  const [
    { default: clustersRouter },
    { default: optionsRouter },
    { default: configRouter },
    { default: cannedRouter },
    { default: faqsRouter },
    { default: systemRouter },
    { default: statsRouter },
    { default: staffRouter },
  ] = await Promise.all([
    import('../src/api/routes/clusters.js'),
    import('../src/api/routes/options.js'),
    import('../src/api/routes/config.js'),
    import('../src/api/routes/canned.js'),
    import('../src/api/routes/faqs.js'),
    import('../src/api/routes/system.js'),
    import('../src/api/routes/stats.js'),
    import('../src/api/routes/staff.js'),
  ]);

  app = express();
  app.use(express.json());
  app.use('/api/clusters', clustersRouter);
  app.use('/api/options', optionsRouter);
  app.use('/api/config', configRouter);
  app.use('/api/canned', cannedRouter);
  app.use('/api/faqs', faqsRouter);
  app.use('/api/system', systemRouter);
  app.use('/api/stats', statsRouter);
  app.use('/api/staff', staffRouter);
  app.use((err, _req, res, _next) => {
    res.status(err.statusCode || 500).json({ success: false, message: err.message, code: err.code });
  });

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      origin = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.$disconnect();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await db.cluster.deleteMany({});
  await db.option.deleteMany({});
  await db.cannedResponse.deleteMany({});
  await db.faq.deleteMany({});
  await db.guildConfig.deleteMany({});
  await db.auditLog.deleteMany({});
});

test('Slash command metadata & Discord UI limits for /control and /faq', () => {
  const controlJson = controlCommand.data.toJSON();
  assert.equal(controlJson.name, 'control');
  assert.equal(controlJson.dm_permission, false);
  assert.ok(controlJson.default_member_permissions, '/control must require Administrator default_member_permissions');
  assert.deepEqual(
    controlJson.options.map((s) => s.name),
    ['dashboard', 'cum', 'loai-ticket', 'panel', 'canned'],
  );

  const faqJson = faqCommand.data.toJSON();
  assert.equal(faqJson.name, 'faq');
  assert.equal(faqJson.default_member_permissions, undefined, '/faq must remain usable by all players');
  assert.deepEqual(
    faqJson.options.map((s) => s.name),
    ['xem', 'danh-sach', 'quan-ly'],
  );

  for (const cmdJson of [controlJson, faqJson]) {
    for (const sub of cmdJson.options || []) {
      assert.ok(sub.description.length <= 100, `Subcommand ${cmdJson.name}.${sub.name} description > 100 chars`);
      let seenOptional = false;
      for (const opt of sub.options || []) {
        assert.ok(opt.description.length <= 100, `Option ${cmdJson.name}.${sub.name}.${opt.name} description > 100 chars`);
        if (opt.required) assert.equal(seenOptional, false);
        else seenOptional = true;
      }
    }
  }

  // Stress test SelectMenu cap (30 items -> capped to 25, max 1 default)
  const manyClusters = Array.from({ length: 30 }, (_, i) => ({
    id: `cl_${i}`,
    key: `cluster-${i}`,
    name: `Cluster ${i}`,
    emoji: '🗺️',
    isActive: i % 2 === 0,
    _count: { tickets: i },
  }));
  const manyOptions = Array.from({ length: 30 }, (_, i) => ({
    id: `op_${i}`,
    name: `Option ${i}`,
    emoji: '🎫',
    clusterKeys: '*',
    isActive: true,
    slaResponseMinutes: 15,
    _count: { tickets: i },
  }));
  const manyCanned = Array.from({ length: 30 }, (_, i) => ({
    id: `cn_${i}`,
    shortcut: `sc-${i}`,
    title: `Template ${i}`,
    content: `Reply ${i}`,
    category: 'General',
  }));
  const manyFaqs = Array.from({ length: 30 }, (_, i) => ({
    id: `fq_${i}`,
    title: `Question ${i}`,
    content: `Answer ${i}`,
    category: 'Server',
    enabled: i % 2 === 0,
    views: i,
  }));

  assertDiscordPayloadValid(buildControlDashboardPresentation({}), 'control-dashboard');
  assertDiscordPayloadValid(buildControlClustersPresentation({ clusters: manyClusters, selectedId: 'cl_3' }), 'control-clusters');
  assertDiscordPayloadValid(buildControlOptionsPresentation({ options: manyOptions, selectedId: 'op_4' }), 'control-options');
  assertDiscordPayloadValid(buildControlConfigPresentation({ config: { ticketAiEnabled: true } }), 'control-config');
  assertDiscordPayloadValid(buildControlCannedPresentation({ items: manyCanned, selectedId: 'cn_5' }), 'control-canned');
  assertDiscordPayloadValid(buildFaqListPresentation({ items: manyFaqs, page: 2, stateKey: 'abc123' }), 'faq-list');
  assertDiscordPayloadValid(buildFaqAdminPresentation({ items: manyFaqs, selectedId: 'fq_2' }), 'faq-admin');
});

test('Backend admin endpoints enforce requireBotAdminClaim and allow claimed Bot Admins', async () => {
  const adminActor = { discordId: adminId, username: 'DiscordAdmin', isAdmin: true };
  const nonAdminActor = { discordId: '200000000000000002', username: 'RegularUser', isAdmin: false };

  // Reject without isAdmin: true
  for (const [method, path, body] of [
    ['POST', '/api/clusters', { key: 'skyblock', name: 'Skyblock' }],
    ['POST', '/api/options', { name: 'Bug Report' }],
    ['PUT', '/api/config', { embedTitle: 'New Title' }],
    ['POST', '/api/canned', { shortcut: 'hi', title: 'Hi', content: 'Hello' }],
    ['POST', '/api/faqs', { title: 'IP?', content: 'play.example.com' }],
    ['GET', '/api/system/status', undefined],
  ]) {
    const noActor = await apiReq(path, { method, body });
    assert.equal(noActor.status, 403, `${method} ${path} must reject missing actor`);
    assert.equal(noActor.body.code, 'BOT_ADMIN_CLAIM_REQUIRED');

    const denied = await apiReq(path, { method, body, actor: nonAdminActor });
    assert.equal(denied.status, 403, `${method} ${path} must reject non-admin actor`);
  }

  // /api/system/telemetry must stay Web-JWT-only (not accessible via X-Bot-Secret)
  const telemetryBot = await apiReq('/api/system/telemetry', { actor: adminActor });
  assert.equal(telemetryBot.status, 401);
  assert.equal(telemetryBot.body.code, 'TOKEN_MISSING');

  // Clusters CRUD + toggle
  const clCreate = await apiReq('/api/clusters', {
    method: 'POST',
    actor: adminActor,
    body: { key: 'skyblock', name: 'Skyblock', emoji: '🏝️', color: '#30D158' },
  });
  assert.equal(clCreate.status, 201);
  const clusterId = clCreate.body.data.id;

  const clToggle = await apiReq(`/api/clusters/${clusterId}/toggle`, { method: 'PATCH', actor: adminActor, body: {} });
  assert.equal(clToggle.status, 200);
  assert.equal(clToggle.body.data.isActive, false);

  const clUpdate = await apiReq(`/api/clusters/${clusterId}`, {
    method: 'PUT',
    actor: adminActor,
    body: { name: 'Skyblock Seasonal' },
  });
  assert.equal(clUpdate.status, 200);
  assert.equal(clUpdate.body.data.name, 'Skyblock Seasonal');

  // Options CRUD + toggle
  const opCreate = await apiReq('/api/options', {
    method: 'POST',
    actor: adminActor,
    body: { name: 'Báo lỗi / Bug', clusterKeys: 'skyblock', slaResponseMinutes: 10 },
  });
  assert.equal(opCreate.status, 201);
  const optionId = opCreate.body.data.id;
  assert.equal((await apiReq(`/api/options/${optionId}/toggle`, { method: 'PATCH', actor: adminActor, body: {} })).body.data.isActive, false);
  assert.equal((await apiReq(`/api/options/${optionId}`, { method: 'DELETE', actor: adminActor })).status, 200);
  assert.equal((await apiReq(`/api/clusters/${clusterId}`, { method: 'DELETE', actor: adminActor })).status, 200);

  // Config GET & PUT (including selectPlaceholder & serverIpConfig)
  const cfgPut = await apiReq('/api/config', {
    method: 'PUT',
    actor: adminActor,
    body: {
      embedTitle: 'Hỗ Trợ Máy Chủ',
      selectPlaceholder: 'Chọn mục bạn cần...',
      serverIpConfig: { enabled: true, replyText: 'IP: play.is7mc.vn', keywords: ['xin ip'], cooldownSeconds: 30 },
    },
  });
  assert.equal(cfgPut.status, 200);
  assert.equal(cfgPut.body.data.selectPlaceholder, 'Chọn mục bạn cần...');
  assert.equal(cfgPut.body.data.serverIpConfig.replyText, 'IP: play.is7mc.vn');

  // Canned CRUD
  const canCreate = await apiReq('/api/canned', {
    method: 'POST',
    actor: adminActor,
    body: { shortcut: 'xinchao', title: 'Chào người chơi', content: 'Chào bạn, BQT sẵn sàng hỗ trợ!' },
  });
  assert.equal(canCreate.status, 201);
  assert.equal((await apiReq('/api/canned', { actor: adminActor })).body.data.length, 1);
  assert.equal((await apiReq(`/api/canned/${canCreate.body.data.id}`, { method: 'DELETE', actor: adminActor })).status, 200);

  // FAQ CRUD & view increment
  const faqCreate = await apiReq('/api/faqs', {
    method: 'POST',
    actor: adminActor,
    body: { title: 'IP máy chủ là gì?', content: 'play.is7mc.vn', keywords: 'ip, port', category: 'Chung', enabled: true },
  });
  assert.equal(faqCreate.status, 201);
  const faqId = faqCreate.body.data.id;
  const faqView1 = await apiReq(`/api/faqs/${faqId}`);
  assert.equal(faqView1.status, 200);
  assert.equal(faqView1.body.data.views, 1);
  assert.equal((await apiReq(`/api/faqs/${faqId}`, { method: 'DELETE', actor: adminActor })).status, 200);

  // System Status & Analytics Stats
  assert.equal((await apiReq('/api/system/status', { actor: adminActor })).status, 200);
  assert.equal((await apiReq('/api/stats/overview', { actor: adminActor })).status, 200);
  assert.equal((await apiReq('/api/stats/by-option', { actor: adminActor })).status, 200);
  assert.equal((await apiReq('/api/staff/metrics', { actor: adminActor })).status, 200);
});

test('Discord /control & /faq interaction flows enforce Guild Admin and UI safety', async () => {
  const guildOwner = { id: adminId, username: 'OwnerAdmin' };
  const normalPlayer = { id: '300000000000000003', username: 'PlayerOne' };
  const guild = { id: testGuildId, ownerId: adminId };
  const adminPerms = { has: (bit) => bit === PermissionFlagsBits.Administrator };
  const manageGuildOnlyPerms = { has: (bit) => bit === PermissionFlagsBits.ManageGuild };

  // Strict verifyControlGuildAdmin: rejects DMs & ManageGuild without Administrator
  assert.equal(verifyControlGuildAdmin({ user: normalPlayer, inGuild: () => false }), false);
  assert.equal(verifyControlGuildAdmin({
    user: normalPlayer,
    guildId: testGuildId,
    guild,
    inGuild: () => true,
    memberPermissions: manageGuildOnlyPerms,
  }), false);
  assert.equal(verifyControlGuildAdmin({
    user: normalPlayer,
    guildId: testGuildId,
    guild,
    inGuild: () => true,
    memberPermissions: adminPerms,
  }), true);

  // Non-admin blocked from /control
  let denyMsg = null;
  await controlCommand.execute({
    user: normalPlayer,
    guildId: testGuildId,
    guild,
    inGuild: () => true,
    memberPermissions: manageGuildOnlyPerms,
    async reply(p) { denyMsg = p; },
  });
  assert.match(denyMsg.content, /Administrator/);

  // Non-admin blocked from /faq quan-ly
  let faqDenyMsg = null;
  await faqCommand.execute({
    user: normalPlayer,
    guildId: testGuildId,
    guild,
    inGuild: () => true,
    memberPermissions: manageGuildOnlyPerms,
    options: { getSubcommand: () => 'quan-ly' },
    async reply(p) { faqDenyMsg = p; },
  });
  assert.match(faqDenyMsg.content, /Administrator/);

  const calls = [];
  const fakeApi = {
    async get(url, opts) {
      calls.push({ method: 'GET', url, headers: opts?.headers });
      if (url === '/api/system/status') return { data: { success: true, data: { snapshot: { host: { cpuPercent: 12.5 }, bot: { online: true, pingMs: 22 } } } } };
      if (url === '/api/stats/overview') return { data: { success: true, data: { totalTickets: 50, openTickets: 3, closedTickets: 45, avgRating: 4.8, ratingCount: 10 } } };
      if (url === '/api/stats/by-option') return { data: { success: true, data: [{ optionId: 'o1', optionName: 'Hỗ trợ chung', count: 30 }] } };
      if (url === '/api/staff/metrics') return { data: { success: true, data: [{ displayName: 'OwnerAdmin', closedTickets: 20, activeTickets: 1, slaComplianceRate: 100 }] } };
      if (url === '/api/clusters') return { data: { success: true, data: [{ id: 'cl_1', key: 'skyblock', name: 'Skyblock', emoji: '🏝️', isActive: true, _count: { tickets: 5 } }] } };
      if (url === '/api/config') return { data: { success: true, data: { embedTitle: 'Ticket Panel', selectPlaceholder: 'Chọn mục...', ticketAiEnabled: true, serverIpConfig: { enabled: true, replyText: 'play.is7mc.vn', keywords: ['ip'] } } } };
      if (url === '/api/faqs?all=true') return { data: { success: true, data: [{ id: 'faq_1', title: 'Cách nạp thẻ?', content: 'Vào shop @everyone', enabled: true, views: 12 }] } };
      if (url.startsWith('/api/faqs/faq_disabled')) return { data: { success: true, data: { id: 'faq_disabled', title: 'Hidden', content: 'Secret', enabled: false } } };
      if (url.startsWith('/api/faqs/faq_1')) return { data: { success: true, data: { id: 'faq_1', title: 'Cách nạp thẻ?', content: 'Vào shop @everyone', enabled: true, views: 13 } } };
      if (url.startsWith('/api/faqs')) return { data: { success: true, data: [{ id: 'faq_1', title: 'Cách nạp thẻ?', content: 'Vào shop @everyone', enabled: true, views: 12 }] } };
      return { data: { success: true, data: [] } };
    },
    async post(url, body, opts) {
      calls.push({ method: 'POST', url, body, headers: opts?.headers });
      return { data: { success: true, data: { id: 'created_1', ...body } } };
    },
    async put(url, body, opts) {
      calls.push({ method: 'PUT', url, body, headers: opts?.headers });
      return { data: { success: true, data: { ...body } } };
    },
  };

  // Admin runs /control dashboard
  let dashReply = null;
  await controlCommand.execute(
    {
      user: guildOwner,
      guildId: testGuildId,
      guild,
      inGuild: () => true,
      deferred: false,
      replied: false,
      options: { getSubcommand: () => 'dashboard' },
      async deferReply() { this.deferred = true; },
      async editReply(p) { dashReply = p; },
    },
    { clientApi: fakeApi },
  );
  assertDiscordPayloadValid(dashReply, 'admin-control-dashboard');
  assert.ok(calls.some((c) => c.url === '/api/system/status' && c.headers?.['X-Bot-Actor']?.includes('"isAdmin":true')));

  // Modals satisfy 45-char limits & modal submit updates IP config cleanly
  let shownModal = null;
  for (const btnId of [
    'control_cluster_create',
    'control_cluster_edit:cl_1',
    'control_option_create',
    'control_config_edit_panel',
    'control_config_edit_ip',
    'control_canned_create',
  ]) {
    shownModal = null;
    await handleControlInteraction(
      {
        customId: btnId,
        user: guildOwner,
        guildId: testGuildId,
        guild,
        inGuild: () => true,
        isButton: () => true,
        async showModal(m) { shownModal = m; },
      },
      { clientApi: fakeApi },
    );
    assertModalValid(shownModal, btnId);
  }

  let ipSavedReply = null;
  await handleControlInteraction(
    {
      customId: 'control_modal_config_ip',
      user: guildOwner,
      guildId: testGuildId,
      guild,
      inGuild: () => true,
      isModalSubmit: () => true,
      isFromMessage: () => true,
      fields: {
        getTextInputValue: (k) => ({
          ip_enabled: 'bat',
          ip_reply_text: 'play.is7mc.vn',
          ip_keywords: 'ip, server ip',
          ip_cooldown: '60',
        }[k] || ''),
      },
      async deferUpdate() {},
      async editReply(p) { ipSavedReply = p; },
    },
    { clientApi: fakeApi },
  );
  assert.match(ipSavedReply.content, /Auto-Reply IP/);
  assert.ok(calls.some((c) => c.method === 'PUT' && c.url === '/api/config' && c.body?.serverIpConfig?.replyText === 'play.is7mc.vn'));

  // Public /faq xem with cong_khai=true enforces allowedMentions: { parse: [] }
  let publicFaqReply = null;
  await faqCommand.execute(
    {
      user: normalPlayer,
      guildId: testGuildId,
      inGuild: () => true,
      deferred: false,
      replied: false,
      options: {
        getSubcommand: () => 'xem',
        getString: () => 'faq_1',
        getBoolean: () => true,
      },
      async deferReply(opts) {
        assert.equal(opts.ephemeral, undefined, 'cong_khai=true should defer publicly');
        this.deferred = true;
      },
      async editReply(p) { publicFaqReply = p; },
    },
    { clientApi: fakeApi },
  );
  assert.deepEqual(publicFaqReply.allowedMentions, { parse: [] });
  assert.match(publicFaqReply.embeds[0].toJSON().title, /Cách nạp thẻ/);

  // Public /faq danh-sach + faq_public_select
  let faqListReply = null;
  await faqCommand.execute(
    {
      user: normalPlayer,
      guildId: testGuildId,
      inGuild: () => true,
      deferred: false,
      replied: false,
      options: { getSubcommand: () => 'danh-sach', getString: () => '' },
      async deferReply() { this.deferred = true; },
      async editReply(p) { faqListReply = p; },
    },
    { clientApi: fakeApi },
  );
  assertDiscordPayloadValid(faqListReply, 'public-faq-list');
  const faqSelectId = faqListReply.components[0].components[0].data.custom_id;

  let disabledFaqSelectReply = null;
  await handleFaqInteraction(
    {
      customId: faqSelectId,
      values: ['faq_disabled'],
      user: normalPlayer,
      guildId: testGuildId,
      inGuild: () => true,
      isStringSelectMenu: () => true,
      async deferUpdate() {},
      async editReply(p) { disabledFaqSelectReply = p; },
    },
    { clientApi: fakeApi },
  );
  assert.match(disabledFaqSelectReply.content, /không còn khả dụng/);

  // Admin FAQ modal check
  shownModal = null;
  await handleFaqInteraction(
    {
      customId: 'faq_admin_create',
      user: guildOwner,
      guildId: testGuildId,
      guild,
      inGuild: () => true,
      isButton: () => true,
      async showModal(m) { shownModal = m; },
    },
    { clientApi: fakeApi },
  );
  assertModalValid(shownModal, 'faq_admin_create');
});
