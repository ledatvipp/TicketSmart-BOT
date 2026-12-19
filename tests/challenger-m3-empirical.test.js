import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';

let tempDir;
let databasePath;
let db;
let app;
let server;
let origin;

// Test actors
const adminId = '900000000000000001';
const seniorId = '900000000000000002';
const modId = '900000000000000003';
const viewerId = '900000000000000004';
const restrictedModId = '900000000000000005';

let adminToken;
let seniorToken;
let modToken;
let viewerToken;
let restrictedModToken;

const BOT_SECRET = 'challenger-m3-test-bot-secret-12345';
const JWT_SECRET = 'challenger-m3-empirical-jwt-secret-at-least-32-chars';

let persistTicketMessage;
let MessageActorType;
let emit;
let getIo;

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

async function request(path, { method = 'GET', body, token, headers: extraHeaders = {} } = {}) {
  const headers = { 'Content-Type': 'application/json', ...extraHeaders };
  if (token) headers['Authorization'] = `Bearer ${token}`;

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
  tempDir = await mkdtemp(join(tmpdir(), 'challenger-m3-emp-'));
  databasePath = join(tempDir, 'test.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = JWT_SECRET;
  process.env.BOT_API_SECRET = BOT_SECRET;
  process.env.BOT_API_ALLOWED_IPS = 'localhost,127.0.0.1,::1';
  process.env.NODE_ENV = 'test';

  const { prisma } = await import('../src/lib/db.js');
  db = prisma;
  await db.$connect();

  const msgService = await import('../src/services/messageService.js');
  persistTicketMessage = msgService.persistTicketMessage;
  MessageActorType = msgService.MessageActorType;

  const realtimeModule = await import('../src/lib/realtime.js');
  emit = realtimeModule.emit;
  getIo = realtimeModule.getIo;

  // Seed staff roles
  await db.staff.createMany({
    data: [
      { discordId: adminId, username: 'AdminUser', role: 'ADMIN' },
      { discordId: seniorId, username: 'SeniorUser', role: 'SENIOR' },
      { discordId: modId, username: 'ModUser', role: 'MOD' },
      { discordId: viewerId, username: 'ViewerUser', role: 'VIEWER' },
      { discordId: restrictedModId, username: 'RestrictedMod', role: 'MOD', allowedOptions: 'opt-sales' },
    ],
  });

  const { generateAccessToken } = await import('../src/api/middleware/auth.js');
  adminToken = generateAccessToken({ discordId: adminId });
  seniorToken = generateAccessToken({ discordId: seniorId });
  modToken = generateAccessToken({ discordId: modId });
  viewerToken = generateAccessToken({ discordId: viewerId });
  restrictedModToken = generateAccessToken({ discordId: restrictedModId });

  // Mount real API routes
  const { default: messageRoutes } = await import('../src/api/routes/messages.js');
  const { default: ticketRoutes } = await import('../src/api/routes/tickets.js');
  const { default: auditRoutes } = await import('../src/api/routes/audit.js');
  const { apiErrorHandler, requestContext } = await import('../src/api/middleware/security.js');

  app = express();
  app.use(requestContext);
  app.use(express.json());
  app.use('/api/messages', messageRoutes);
  app.use('/api/tickets', ticketRoutes);
  app.use('/api/audit', auditRoutes);
  app.use(apiErrorHandler);

  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  origin = `http://127.0.0.1:${server.address().port}`;

  realtimeModule.attachSocket(server);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.$disconnect();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await db.auditLog.deleteMany();
  await db.message.deleteMany();
  await db.ticketMove.deleteMany();
  await db.ticket.deleteMany();
  await db.option.deleteMany();
});

// ============================================================================
// SUITE 1: INTERNAL NOTES SECURITY ISOLATION & RBAC BOUNDARIES
// ============================================================================

test('C2-1.1: Unauthenticated requests to /api/messages and /api/messages/internal are strictly rejected with 401', async () => {
  const getRes = await request('/api/messages?ticketId=t-100');
  assert.equal(getRes.status, 401, 'Unauthenticated GET /api/messages must return 401');

  const postRes = await request('/api/messages/internal', {
    method: 'POST',
    body: { ticketId: 't-100', content: 'Secret internal note' },
  });
  assert.equal(postRes.status, 401, 'Unauthenticated POST /api/messages/internal must return 401');
});

test('C2-1.2: VIEWER role cannot access internal notes via GET /api/messages even with includeInternal=true', async () => {
  const option = await db.option.create({
    data: { id: 'opt-general', name: 'General Support', description: 'General option' },
  });

  const ticket = await db.ticket.create({
    data: {
      id: 't-sec-1',
      ticketNum: 101,
      type: 'support',
      optionId: option.id,
      creatorId: 'user-001',
      creatorName: 'Customer',
      channelId: '100000000000000001',
      status: 'open',
    },
  });

  // Create 1 public message and 1 internal note
  await db.message.create({
    data: {
      ticketId: ticket.id,
      authorId: 'user-001',
      authorName: 'Customer',
      content: 'Hello I need help',
      isInternal: false,
      timestamp: new Date('2026-10-16T10:00:00Z'),
    },
  });
  await db.message.create({
    data: {
      ticketId: ticket.id,
      authorId: modId,
      authorName: 'ModUser',
      content: 'CONFIDENTIAL: Check customer fraud score',
      isInternal: true,
      timestamp: new Date('2026-10-16T10:05:00Z'),
    },
  });

  // 1. VIEWER calls with includeInternal=false -> returns only public message
  const resViewerNoFlag = await request(`/api/messages?ticketId=${ticket.id}`, { token: viewerToken });
  assert.equal(resViewerNoFlag.status, 200);
  assert.equal(resViewerNoFlag.body.data.length, 1);
  assert.equal(resViewerNoFlag.body.data[0].content, 'Hello I need help');
  assert.equal(resViewerNoFlag.body.data[0].isInternal, false);

  // 2. VIEWER calls with includeInternal=true -> MUST NOT leak internal note!
  const resViewerWithFlag = await request(`/api/messages?ticketId=${ticket.id}&includeInternal=true`, { token: viewerToken });
  assert.equal(resViewerWithFlag.status, 200);
  assert.equal(resViewerWithFlag.body.data.length, 1, 'VIEWER must receive exactly 1 message');
  assert.equal(resViewerWithFlag.body.data[0].content, 'Hello I need help');
  assert.equal(resViewerWithFlag.body.data[0].isInternal, false);
  const leaked = resViewerWithFlag.body.data.some((m) => m.isInternal === true || m.content.includes('CONFIDENTIAL'));
  assert.equal(leaked, false, 'Security violation: VIEWER must NEVER see internal notes');

  // 3. MOD calls with includeInternal=true -> receives BOTH messages
  const resModWithFlag = await request(`/api/messages?ticketId=${ticket.id}&includeInternal=true`, { token: modToken });
  assert.equal(resModWithFlag.status, 200);
  assert.equal(resModWithFlag.body.data.length, 2, 'MOD with includeInternal=true must receive both messages');
  assert.ok(resModWithFlag.body.data.some((m) => m.isInternal === true));
});

test('C2-1.3: VIEWER role cannot create internal notes via POST /api/messages/internal (403 FORBIDDEN)', async () => {
  const option = await db.option.create({
    data: { id: 'opt-general', name: 'General', description: 'General' },
  });
  const ticket = await db.ticket.create({
    data: {
      id: 't-sec-2',
      ticketNum: 102,
      type: 'support',
      optionId: option.id,
      creatorId: 'user-002',
      creatorName: 'Customer2',
      channelId: '100000000000000002',
      status: 'open',
    },
  });

  const res = await request('/api/messages/internal', {
    method: 'POST',
    token: viewerToken,
    body: { ticketId: ticket.id, content: 'Malicious viewer note injection' },
  });

  assert.equal(res.status, 403, 'VIEWER role must receive 403 Forbidden on POST /api/messages/internal');
  assert.equal(res.body.code, 'FORBIDDEN');

  // Verify database: 0 messages created
  const count = await db.message.count({ where: { ticketId: ticket.id } });
  assert.equal(count, 0, 'No message must be inserted when VIEWER attempts to write note');
});

test('C2-1.4: Staff (MOD) and Discord Bot can create internal notes with audit log and legacy sync', async () => {
  const option = await db.option.create({
    data: { id: 'opt-general', name: 'General', description: 'General' },
  });
  const ticket = await db.ticket.create({
    data: {
      id: 't-sec-3',
      ticketNum: 103,
      type: 'support',
      optionId: option.id,
      creatorId: 'user-003',
      creatorName: 'Customer3',
      channelId: '100000000000000003',
      status: 'open',
    },
  });

  // 1. Staff creates internal note via MOD token
  const resMod = await request('/api/messages/internal', {
    method: 'POST',
    token: modToken,
    body: { ticketId: ticket.id, content: 'Mod internal note content' },
  });
  assert.equal(resMod.status, 201);
  assert.equal(resMod.body.success, true);
  assert.equal(resMod.body.data.isInternal, true);
  assert.equal(resMod.body.data.authorId, modId);
  assert.equal(resMod.body.data.authorName, 'ModUser');

  // Verify ticket.note legacy synchronization
  const updatedTicket1 = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.equal(updatedTicket1.note, 'Mod internal note content');

  // Verify audit log creation
  const audit1 = await db.auditLog.findFirst({
    where: { ticketId: ticket.id, action: 'ticket.internal_message' },
  });
  assert.ok(audit1);
  assert.equal(audit1.actorId, modId);
  assert.equal(audit1.actorKind, 'user');

  // 2. Bot creates internal note via X-Bot-Secret and X-Bot-Actor
  const botActor = JSON.stringify({ discordId: '888888888888888888', username: 'DiscordStaffOfficer' });
  const resBot = await request('/api/messages/internal', {
    method: 'POST',
    headers: {
      'x-bot-secret': BOT_SECRET,
      'x-bot-actor': botActor,
    },
    body: { ticketId: ticket.id, content: 'Bot command slash note recorded' },
  });
  assert.equal(resBot.status, 201);
  assert.equal(resBot.body.data.isInternal, true);
  assert.equal(resBot.body.data.authorId, '888888888888888888');
  assert.equal(resBot.body.data.authorName, 'DiscordStaffOfficer');

  // Verify ticket.note legacy update
  const updatedTicket2 = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.equal(updatedTicket2.note, 'Bot command slash note recorded');

  // Verify audit log for bot
  const audit2 = await db.auditLog.findFirst({
    where: { ticketId: ticket.id, actorId: '888888888888888888' },
  });
  assert.ok(audit2);
  assert.equal(audit2.actorKind, 'bot');
});

test('C2-1.5: Object Scoping: Staff cannot access internal notes of ticket outside allowed options', async () => {
  const optSales = await db.option.create({
    data: { id: 'opt-sales', name: 'Sales', description: 'Sales' },
  });
  const optSecret = await db.option.create({
    data: { id: 'opt-secret', name: 'Secret Support', description: 'Secret' },
  });

  const secretTicket = await db.ticket.create({
    data: {
      id: 't-sec-secret',
      ticketNum: 104,
      type: 'support',
      optionId: optSecret.id,
      creatorId: 'user-004',
      creatorName: 'Customer4',
      channelId: '100000000000000004',
      status: 'open',
    },
  });

  // RestrictedMod only has access to 'opt-sales'
  const getRes = await request(`/api/messages?ticketId=${secretTicket.id}&includeInternal=true`, {
    token: restrictedModToken,
  });
  assert.equal(getRes.status, 404, 'Must return 404 for tickets outside staff allowed options');

  const postRes = await request('/api/messages/internal', {
    method: 'POST',
    token: restrictedModToken,
    body: { ticketId: secretTicket.id, content: 'Unauthorized note attempt' },
  });
  assert.equal(postRes.status, 404, 'Must return 404 on write attempt outside allowed options');
});

test('C2-1.6: GET /api/tickets/:id redacts note, aiSummary, and internal messages for VIEWER', async () => {
  const option = await db.option.create({
    data: { id: 'opt-general', name: 'General', description: 'General' },
  });
  const ticket = await db.ticket.create({
    data: {
      id: 't-sec-detail',
      ticketNum: 105,
      type: 'support',
      optionId: option.id,
      creatorId: 'user-005',
      creatorName: 'Customer5',
      channelId: '100000000000000005',
      status: 'open',
      note: 'Super secret staff assessment',
      aiSummary: 'Internal AI notes',
    },
  });

  await db.message.create({
    data: {
      ticketId: ticket.id,
      authorId: modId,
      authorName: 'Mod',
      content: 'Internal message within ticket detail',
      isInternal: true,
      timestamp: new Date(),
    },
  });

  // VIEWER requests ticket detail
  const resViewer = await request(`/api/tickets/${ticket.id}`, { token: viewerToken });
  assert.equal(resViewer.status, 200);
  assert.equal(resViewer.body.data.note, undefined, 'ticket.note must be stripped/undefined for VIEWER');
  assert.equal(resViewer.body.data.aiSummary, undefined, 'ticket.aiSummary must be stripped/undefined for VIEWER');
  assert.equal(resViewer.body.data.messages.length, 0, 'Internal messages must be excluded for VIEWER');

  // MOD requests ticket detail
  const resMod = await request(`/api/tickets/${ticket.id}`, { token: modToken });
  assert.equal(resMod.status, 200);
  assert.equal(resMod.body.data.note, 'Super secret staff assessment');
  assert.equal(resMod.body.data.messages.length, 1);
  assert.equal(resMod.body.data.messages[0].isInternal, true);
});

test('C2-1.7: GET /api/tickets/:id/transcript.md enforces ticket.exportInternal permission', async () => {
  const option = await db.option.create({
    data: { id: 'opt-general', name: 'General', description: 'General' },
  });
  const ticket = await db.ticket.create({
    data: {
      id: 't-sec-trans',
      ticketNum: 106,
      type: 'support',
      optionId: option.id,
      creatorId: 'user-006',
      creatorName: 'Customer6',
      channelId: '100000000000000006',
      status: 'closed',
      note: 'Private staff resolution note',
    },
  });
  await db.message.create({
    data: {
      ticketId: ticket.id,
      authorId: modId,
      authorName: 'Mod',
      content: 'Private investigation message',
      isInternal: true,
      timestamp: new Date(),
    },
  });

  // 1. VIEWER requests transcript with includeInternal=true -> 403 Forbidden (no ticket.exportInternal)
  const resViewer = await request(`/api/tickets/${ticket.id}/transcript.md?includeInternal=true`, { token: viewerToken });
  assert.equal(resViewer.status, 403);

  // 2. MOD has ticket.export but NOT ticket.exportInternal -> 403 when requesting includeInternal=true
  const resModInternal = await request(`/api/tickets/${ticket.id}/transcript.md?includeInternal=true`, { token: modToken });
  assert.equal(resModInternal.status, 403);

  // 3. MOD requesting without includeInternal -> 200 OK, but NO internal note or private message
  const resModPublic = await request(`/api/tickets/${ticket.id}/transcript.md`, { token: modToken });
  assert.equal(resModPublic.status, 200);
  assert.ok(!resModPublic.body.includes('Private staff resolution note'));
  assert.ok(!resModPublic.body.includes('Private investigation message'));

  // 4. SENIOR has ticket.exportInternal -> 200 OK with internal note included
  const resSenior = await request(`/api/tickets/${ticket.id}/transcript.md?includeInternal=true`, { token: seniorToken });
  assert.equal(resSenior.status, 200);
  assert.ok(resSenior.body.includes('Private staff resolution note'));
  assert.ok(resSenior.body.includes('Private investigation message'));
});

// ============================================================================
// SUITE 2: SOCKET.IO ROOM ISOLATION & REALTIME LEAKS
// ============================================================================

test('C2-2.1: Socket.IO handshake enforces JWT authentication and ticket.view permission', async () => {
  const io = getIo();
  assert.ok(io, 'Socket.IO instance must be initialized');

  // Test middleware directly from main namespace
  const middleware = io.of('/')._fns[0];
  assert.equal(typeof middleware, 'function');

  // Missing token
  await new Promise((resolve) => {
    middleware({ handshake: { auth: {} }, request: { socket: { remoteAddress: '127.0.0.1' } } }, (err) => {
      assert.ok(err);
      assert.equal(err.message, 'Missing access token');
      resolve();
    });
  });

  // Invalid token
  await new Promise((resolve) => {
    middleware({ handshake: { auth: { token: 'invalid.jwt.token' } }, request: { socket: { remoteAddress: '127.0.0.1' } } }, (err) => {
      assert.ok(err);
      assert.equal(err.message, 'Unauthorized');
      resolve();
    });
  });

  // Valid token for viewer
  await new Promise((resolve) => {
    const socket = { handshake: { auth: { token: viewerToken } }, request: { socket: { remoteAddress: '127.0.0.1' } }, once: () => {} };
    middleware(socket, (err) => {
      assert.equal(err, undefined);
      assert.ok(socket.user);
      assert.equal(socket.user.role, 'VIEWER');
      resolve();
    });
  });
});

test('C2-2.2: Socket.IO ticket:subscribe strictly isolates ticket:<id>:internal room away from VIEWER', async () => {
  const option = await db.option.create({
    data: { id: 'opt-general', name: 'General', description: 'General' },
  });
  const ticket = await db.ticket.create({
    data: {
      id: 't-sock-1',
      ticketNum: 107,
      type: 'support',
      optionId: option.id,
      creatorId: 'user-007',
      creatorName: 'Customer7',
      channelId: '100000000000000007',
      status: 'open',
    },
  });

  const { findAccessibleTicket, canViewInternal } = await import('../src/api/security/policy.js');

  // Helper simulating connection handler for ticket:subscribe
  async function simulateSubscribe(user, ticketId) {
    const rooms = new Set();
    const accessible = await findAccessibleTicket({ id: ticketId, user });
    if (!accessible) return { ok: false, code: 'NOT_FOUND', rooms };

    rooms.add(`ticket:${ticketId}`);
    if (canViewInternal(user)) {
      rooms.add(`ticket:${ticketId}:internal`);
    }
    return { ok: true, rooms };
  }

  // 1. Viewer user
  const viewerUser = { role: 'VIEWER', discordId: viewerId };
  const viewerSub = await simulateSubscribe(viewerUser, ticket.id);
  assert.equal(viewerSub.ok, true);
  assert.ok(viewerSub.rooms.has(`ticket:${ticket.id}`), 'VIEWER must join public ticket room');
  assert.ok(!viewerSub.rooms.has(`ticket:${ticket.id}:internal`), 'VIEWER must NEVER join internal room');

  // 2. Mod user
  const modUser = { role: 'MOD', discordId: modId };
  const modSub = await simulateSubscribe(modUser, ticket.id);
  assert.equal(modSub.ok, true);
  assert.ok(modSub.rooms.has(`ticket:${ticket.id}`));
  assert.ok(modSub.rooms.has(`ticket:${ticket.id}:internal`), 'MOD must join internal room');
});

test('C2-2.3: Socket.IO emission: internal message events are delivered ONLY to ticket:<id>:internal', async () => {
  const option = await db.option.create({
    data: { id: 'opt-general', name: 'General', description: 'General' },
  });
  const ticket = await db.ticket.create({
    data: {
      id: 't-sock-2',
      ticketNum: 108,
      type: 'support',
      optionId: option.id,
      creatorId: 'user-008',
      creatorName: 'Customer8',
      channelId: '100000000000000008',
      status: 'open',
    },
  });

  const io = getIo();
  const interceptedEmissions = [];

  const originalTo = io.to.bind(io);
  io.to = (room) => {
    return {
      emit: (event, payload) => {
        interceptedEmissions.push({ room, event, payload });
      },
    };
  };

  try {
    // 1. Emit Internal Note message
    emit(`ticket:${ticket.id}:message`, {
      id: 'msg-internal-99',
      ticketId: ticket.id,
      content: 'Internal staff instruction',
      isInternal: true,
      optionId: option.id,
    });

    // Wait microtask tick for async routing
    await new Promise((r) => setTimeout(r, 50));

    // Must be sent ONLY to ticket:<id>:internal
    const internalRooms = interceptedEmissions.filter((e) => e.room === `ticket:${ticket.id}:internal`);
    const publicRooms = interceptedEmissions.filter((e) => e.room === `ticket:${ticket.id}`);
    const globalRooms = interceptedEmissions.filter((e) => e.room === 'tickets:all' || e.room === `option:${option.id}`);

    assert.ok(internalRooms.length >= 1, 'Internal note must be emitted to ticket:<id>:internal');
    assert.equal(publicRooms.length, 0, 'Internal note must NEVER be emitted to public ticket room');
    assert.equal(globalRooms.length, 0, 'Internal note must NEVER be emitted to tickets:all or option room');

    // 2. Emit Ticket Updated with note field
    interceptedEmissions.length = 0;
    emit(`ticket:${ticket.id}:updated`, {
      id: ticket.id,
      status: 'open',
      note: 'Confidential investigation note',
      optionId: option.id,
    });

    await new Promise((r) => setTimeout(r, 50));

    // Public room gets sanitized payload without note
    const publicUpdate = interceptedEmissions.find((e) => e.room === `ticket:${ticket.id}`);
    assert.ok(publicUpdate, 'Public update must be emitted to ticket room');
    assert.equal(publicUpdate.payload.note, undefined, 'Public update must strip note field');

    // Internal room gets payload with note
    const internalUpdate = interceptedEmissions.find((e) => e.room === `ticket:${ticket.id}:internal`);
    assert.ok(internalUpdate, 'Internal update must be emitted to internal room');
    assert.equal(internalUpdate.payload.note, 'Confidential investigation note');
  } finally {
    io.to = originalTo;
  }
});

// ============================================================================
// SUITE 3: SLA firstResponseAt DRIFT VERIFICATION
// ============================================================================

test('C2-3.1: SLA firstResponseAt does NOT drift when internal notes are added across all lifecycle phases', async () => {
  const option = await db.option.create({
    data: { id: 'opt-sla', name: 'SLA Option', description: 'SLA' },
  });

  const openedAt = new Date('2026-10-16T08:00:00Z');
  const ticket = await db.ticket.create({
    data: {
      id: 't-sla-drift-1',
      ticketNum: 109,
      type: 'support',
      optionId: option.id,
      creatorId: 'user-009',
      creatorName: 'Customer9',
      channelId: '100000000000000009',
      status: 'open',
      openedAt,
      firstResponseAt: null,
      lastMessageAt: null,
      messageCount: 0,
    },
  });

  // Step A: Brand new ticket has firstResponseAt = null
  assert.equal(ticket.firstResponseAt, null);

  // Step B: Add Internal Note #1 before customer speaks
  const tInternal1 = new Date('2026-10-16T08:05:00Z');
  await persistTicketMessage({
    ticketId: ticket.id,
    authorId: modId,
    authorName: 'Mod',
    content: 'Initial triage note before user input',
    isInternal: true,
    timestamp: tInternal1,
  }, { actorType: MessageActorType.INTERNAL });

  const afterNote1 = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.equal(afterNote1.messageCount, 1, 'Message count must increment for note');
  assert.equal(afterNote1.firstResponseAt, null, 'Internal note MUST NOT set firstResponseAt');
  assert.equal(afterNote1.lastMessageAt, null, 'Internal note MUST NOT update lastMessageAt');
  assert.equal(afterNote1.workflowStatus, ticket.workflowStatus, 'Internal note MUST NOT alter workflowStatus');

  // Step C: Customer sends their issue description
  const tUser = new Date('2026-10-16T08:10:00Z');
  await persistTicketMessage({
    ticketId: ticket.id,
    authorId: 'user-009',
    authorName: 'Customer9',
    content: 'I cannot login to server',
    isInternal: false,
    timestamp: tUser,
  }, { actorType: MessageActorType.USER });

  const afterUser = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.equal(afterUser.workflowStatus, 'waiting_staff');
  assert.equal(afterUser.firstResponseAt, null, 'Customer message must not set firstResponseAt');

  // Step D: Staff writes Internal Note #2 while customer is waiting_staff
  const tInternal2 = new Date('2026-10-16T08:15:00Z');
  await persistTicketMessage({
    ticketId: ticket.id,
    authorId: modId,
    authorName: 'Mod',
    content: 'Checked database, user password expired',
    isInternal: true,
    timestamp: tInternal2,
  }, { actorType: MessageActorType.INTERNAL });

  const afterNote2 = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.equal(afterNote2.firstResponseAt, null, 'Internal note while waiting_staff MUST NOT set firstResponseAt');
  assert.equal(afterNote2.workflowStatus, 'waiting_staff', 'Internal note MUST NOT change waiting_staff to waiting_user');

  // Step E: Staff sends FIRST PUBLIC response to customer
  const tStaff1 = new Date('2026-10-16T08:20:00Z');
  await persistTicketMessage({
    ticketId: ticket.id,
    authorId: modId,
    authorName: 'Mod',
    content: 'Hello, please reset your password via /reset',
    isInternal: false,
    timestamp: tStaff1,
  }, { actorType: MessageActorType.STAFF });

  const afterStaff1 = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.deepEqual(afterStaff1.firstResponseAt, tStaff1, 'First staff reply must set firstResponseAt');
  assert.equal(afterStaff1.workflowStatus, 'waiting_user');

  // Step F: Staff writes Internal Note #3 AFTER first response
  const tInternal3 = new Date('2026-10-16T08:25:00Z');
  await persistTicketMessage({
    ticketId: ticket.id,
    authorId: modId,
    authorName: 'Mod',
    content: 'Waiting for user to confirm reset',
    isInternal: true,
    timestamp: tInternal3,
  }, { actorType: MessageActorType.INTERNAL });

  const afterNote3 = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.deepEqual(afterNote3.firstResponseAt, tStaff1, 'DRIFT CHECK: firstResponseAt MUST NOT drift after internal note');

  // Step G: Staff sends SECOND PUBLIC response
  const tStaff2 = new Date('2026-10-16T08:30:00Z');
  await persistTicketMessage({
    ticketId: ticket.id,
    authorId: modId,
    authorName: 'Mod',
    content: 'Did you receive the email?',
    isInternal: false,
    timestamp: tStaff2,
  }, { actorType: MessageActorType.STAFF });

  const afterStaff2 = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.deepEqual(afterStaff2.firstResponseAt, tStaff1, 'DRIFT CHECK: firstResponseAt MUST NOT drift after second staff reply');
  assert.deepEqual(afterStaff2.lastStaffMessageAt, tStaff2);

  // Step H: Historical staff reply arrives out-of-order with timestamp BEFORE tStaff1
  const tHistoricalStaff = new Date('2026-10-16T08:12:00Z');
  await persistTicketMessage({
    ticketId: ticket.id,
    authorId: modId,
    authorName: 'Mod',
    content: 'Quick note from discord sync earlier',
    isInternal: false,
    timestamp: tHistoricalStaff,
  }, { actorType: MessageActorType.STAFF });

  const afterHistorical = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.deepEqual(afterHistorical.firstResponseAt, tHistoricalStaff, 'Historical earlier reply correctly backdates true first response');

  // Step I: Another later staff message arrives
  const tStaff3 = new Date('2026-10-16T08:45:00Z');
  await persistTicketMessage({
    ticketId: ticket.id,
    authorId: modId,
    authorName: 'Mod',
    content: 'Ticket resolved',
    isInternal: false,
    timestamp: tStaff3,
  }, { actorType: MessageActorType.STAFF });

  const afterStaff3 = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.deepEqual(afterStaff3.firstResponseAt, tHistoricalStaff, 'firstResponseAt remains strictly pinned to true earliest response');
});

// ============================================================================
// SUITE 4: AUDIT LOG STRESS TESTING — EDGE-CASE FILTERS
// ============================================================================

test('C2-4.1: Audit Log rejects malformed date inputs with 400 Bad Request', async () => {
  const invalidDates = [
    'invalid-date',
    '2026-99-99',
    'NaN',
    'not_a_date_string',
    '2026-02-31T25:99:99Z',
  ];

  for (const bad of invalidDates) {
    const resFrom = await request(`/api/audit?startDate=${encodeURIComponent(bad)}`, { token: adminToken });
    assert.equal(resFrom.status, 400, `startDate=${bad} must return 400`);
    assert.equal(resFrom.body.success, false);

    const resTo = await request(`/api/audit?endDate=${encodeURIComponent(bad)}`, { token: adminToken });
    assert.equal(resTo.status, 400, `endDate=${bad} must return 400`);
    assert.equal(resTo.body.success, false);
  }

  // Empty string date parameter is safely treated as omitted
  const resEmptyDate = await request('/api/audit?startDate=&endDate=', { token: adminToken });
  assert.equal(resEmptyDate.status, 200, 'Empty date params must be safely ignored');
});

test('C2-4.2: Audit Log date range: YYYY-MM-DD end date is extended to 23:59:59.999Z', async () => {
  // Seed audit entry at 15:30:00 on 2026-10-15
  await db.auditLog.create({
    data: {
      action: 'ticket.test_action',
      actorId: adminId,
      actorName: 'Admin',
      actorKind: 'user',
      metadata: '{}',
      createdAt: new Date('2026-10-15T15:30:00.000Z'),
    },
  });

  // Querying with endDate=2026-10-15 must catch the event because it extends to 23:59:59.999Z
  const res = await request('/api/audit?startDate=2026-10-15&endDate=2026-10-15', { token: adminToken });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.total, 1, 'Must capture events within the 23:59:59.999Z day extension');

  // Querying with endDate=2026-10-14 must NOT catch the event
  const resMiss = await request('/api/audit?endDate=2026-10-14', { token: adminToken });
  assert.equal(resMiss.status, 200);
  assert.equal(resMiss.body.data.total, 0);
});

test('C2-4.3: Audit Log category and action filtering edge cases', async () => {
  await db.auditLog.createMany({
    data: [
      { action: 'ticket.create', actorId: '1', actorName: 'U1', actorKind: 'user', metadata: '{}' },
      { action: 'ticket.close', actorId: '1', actorName: 'U1', actorKind: 'user', metadata: '{}' },
      { action: 'staff.role_change', actorId: '2', actorName: 'U2', actorKind: 'user', metadata: '{}' },
      { action: 'config.update', actorId: '3', actorName: 'U3', actorKind: 'system', metadata: '{}' },
    ],
  });

  // category=ticket filters all ticket.* actions
  const resTicket = await request('/api/audit?category=ticket', { token: adminToken });
  assert.equal(resTicket.status, 200);
  assert.equal(resTicket.body.data.total, 2);

  // category=ALL is ignored
  const resAllCat = await request('/api/audit?category=ALL', { token: adminToken });
  assert.equal(resAllCat.status, 200);
  assert.equal(resAllCat.body.data.total, 4);

  // action=ticket.close filters exact action
  const resExact = await request('/api/audit?action=ticket.close', { token: adminToken });
  assert.equal(resExact.status, 200);
  assert.equal(resExact.body.data.total, 1);

  // category over 50 chars -> 400
  const resOverCat = await request(`/api/audit?category=${'a'.repeat(51)}`, { token: adminToken });
  assert.equal(resOverCat.status, 400);

  // category empty whitespace -> 400
  const resWhitespaceCat = await request('/api/audit?category=%20%20%20', { token: adminToken });
  assert.equal(resWhitespaceCat.status, 400);
});

test('C2-4.4: Audit Log actorKind validation strictly enforces enum and rejects SQLi/invalid inputs', async () => {
  // Invalid actorKind enum values
  const invalidKinds = ['invalid_kind', 'hacker', 'admin', 'user\' OR 1=1 --', 'SELECT'];
  for (const kind of invalidKinds) {
    const res = await request(`/api/audit?actorKind=${encodeURIComponent(kind)}`, { token: adminToken });
    assert.equal(res.status, 400, `actorKind=${kind} must return 400`);
    assert.equal(res.body.success, false);
  }

  // Valid kinds: user, bot, system, ai, ALL
  for (const valid of ['user', 'bot', 'system', 'ai', 'ALL']) {
    const res = await request(`/api/audit?actorKind=${valid}`, { token: adminToken });
    assert.equal(res.status, 200, `actorKind=${valid} must return 200`);
  }
});

test('C2-4.5: Audit Log pagination stress tests: boundary violations return 400', async () => {
  const badPagination = [
    { page: 0 },
    { page: -5 },
    { page: 'abc' },
    { page: 1.5 },
    { page: 10001 },
    { limit: 0 },
    { limit: -1 },
    { limit: 201 },
    { limit: 'xyz' },
    { offset: -1 },
    { offset: 'bad' },
  ];

  for (const params of badPagination) {
    const qs = new URLSearchParams(params).toString();
    const res = await request(`/api/audit?${qs}`, { token: adminToken });
    assert.equal(res.status, 400, `Pagination params ${qs} must return 400 Bad Request`);
  }

  // Valid pagination with high page
  const resHigh = await request('/api/audit?page=100&limit=50', { token: adminToken });
  assert.equal(resHigh.status, 200);
  assert.equal(resHigh.body.data.page, 100);
  assert.equal(resHigh.body.data.limit, 50);
  assert.equal(resHigh.body.data.items.length, 0);
});

// ============================================================================
// SUITE 5: AUDIT LOG SEARCH SANITIZATION & INJECTION IMMUNITY
// ============================================================================

test('C2-5.1: Audit search immunity against SQL wildcards, injection payloads, regexes, and XSS', async () => {
  await db.auditLog.create({
    data: {
      action: 'ticket.search_victim',
      actorId: '123456789012345678',
      actorName: 'SafeVictim',
      actorKind: 'user',
      metadata: JSON.stringify({ detail: 'Exact target match' }),
    },
  });

  const attackPayloads = [
    { query: "'; DROP TABLE AuditLog; --", desc: 'SQL Injection DROP TABLE' },
    { query: "' OR '1'='1' --", desc: 'SQL Injection 1=1' },
    { query: '%_[]', desc: 'SQL LIKE wildcards' },
    { query: '^.*[a-z]+$', desc: 'Regex special characters' },
    { query: '<script>alert("audit")</script>', desc: 'Cross-Site Scripting HTML tag' },
    { query: '🔍 Kiểm toán vé #99 🔥', desc: 'Unicode and emojis' },
    { query: 'test\u0000nullbyte\u0008char', desc: 'Control characters' },
    { query: 'a'.repeat(100), desc: 'Max allowed string length (100 chars)' },
  ];

  for (const attack of attackPayloads) {
    const res = await request(`/api/audit?q=${encodeURIComponent(attack.query)}`, { token: adminToken });
    assert.equal(res.status, 200, `Search payload "${attack.desc}" must execute safely without crash (200 OK)`);
    assert.ok(Array.isArray(res.body.data.items), 'Response must contain items array');
  }

  // Length violation: 101 characters must return 400
  const resOver = await request(`/api/audit?q=${'a'.repeat(101)}`, { token: adminToken });
  assert.equal(resOver.status, 400, 'Search query over 100 characters must return 400');

  // Whitespace only search must return 400
  const resWhitespace = await request('/api/audit?q=%20%20%20', { token: adminToken });
  assert.equal(resWhitespace.status, 400, 'Whitespace only search query must return 400');
});

// ============================================================================
// SUITE 6: GET /api/audit/:id 404 & ACCESS CONTROL SECURITY CHECKS
// ============================================================================

test('C2-6.1: GET /api/audit/:id enforces authentication and rejects VIEWER role (403)', async () => {
  const audit = await db.auditLog.create({
    data: {
      id: 'audit-test-entry-1',
      action: 'ticket.test',
      actorId: '1',
      actorName: 'Admin',
      actorKind: 'user',
      metadata: '{}',
    },
  });

  // 1. Unauthenticated request -> 401
  const resUnauth = await request(`/api/audit/${audit.id}`);
  assert.equal(resUnauth.status, 401);

  // 2. VIEWER role -> 403 Forbidden (VIEWER lacks audit.view)
  const resViewer = await request(`/api/audit/${audit.id}`, { token: viewerToken });
  assert.equal(resViewer.status, 403);
  assert.equal(resViewer.body.code, 'FORBIDDEN');
});

test('C2-6.2: GET /api/audit/:id returns 404 for non-existent IDs without leaking stack trace', async () => {
  const res = await request('/api/audit/audit-non-existent-99999', { token: adminToken });
  assert.equal(res.status, 404);
  assert.equal(res.body.success, false);
  assert.equal(res.body.message, 'Không tìm thấy bản ghi kiểm toán');
  assert.equal(res.body.stack, undefined, 'Must not leak error stack trace');
  assert.equal(res.body.error, undefined);
});

test('C2-6.3: GET /api/audit/:id rejects malformed / path-traversal IDs with 400', async () => {
  const malformedIds = [
    '..%2F..%2Fetc%2Fpasswd',
    'audit;DROP TABLE AuditLog',
    'audit\u0000bad',
    'a'.repeat(129),
  ];

  for (const badId of malformedIds) {
    const res = await request(`/api/audit/${badId}`, { token: adminToken });
    assert.ok([400, 404].includes(res.status), `Malformed ID "${badId}" must return 400 or 404`);
  }
});

test('C2-6.4: GET /api/audit/:id HIDES existence (returns 404) across departmental option boundaries', async () => {
  const optPublic = await db.option.create({
    data: { id: 'opt-sales', name: 'Sales Department', description: 'Public' },
  });
  const optSecret = await db.option.create({
    data: { id: 'opt-secret-hr', name: 'HR Department', description: 'Secret' },
  });

  const secretTicket = await db.ticket.create({
    data: {
      id: 't-hr-confidential',
      ticketNum: 999,
      type: 'support',
      optionId: optSecret.id,
      creatorId: 'user-vip',
      creatorName: 'VipUser',
      channelId: '999999999999999999',
      status: 'open',
    },
  });

  const secretAuditLog = await db.auditLog.create({
    data: {
      id: 'audit-hr-001',
      action: 'ticket.discipline_action',
      actorId: adminId,
      actorName: 'Admin',
      actorKind: 'user',
      ticketId: secretTicket.id,
      metadata: JSON.stringify({ disciplinaryAction: 'Suspended staff member' }),
    },
  });

  // RestrictedMod only has access to opt-sales
  const resRestricted = await request(`/api/audit/${secretAuditLog.id}`, { token: restrictedModToken });
  assert.equal(resRestricted.status, 404, 'Must return 404 to hide audit log existence outside allowed options');
  assert.equal(resRestricted.body.message, 'Không tìm thấy bản ghi kiểm toán');

  // ADMIN can access with full ticket metadata and parsed audit log metadata
  const resAdmin = await request(`/api/audit/${secretAuditLog.id}`, { token: adminToken });
  assert.equal(resAdmin.status, 200);
  assert.equal(resAdmin.body.data.id, secretAuditLog.id);
  assert.equal(resAdmin.body.data.ticket.ticketNum, 999);
  assert.equal(resAdmin.body.data.metadata.disciplinaryAction, 'Suspended staff member');

  // System audit log with ticketId = null is visible to staff with audit.view
  const systemAudit = await db.auditLog.create({
    data: {
      id: 'audit-sys-001',
      action: 'system.backup',
      actorId: 'system',
      actorName: 'System',
      actorKind: 'system',
      ticketId: null,
      metadata: JSON.stringify({ sizeBytes: 1048576 }),
    },
  });

  const resModSys = await request(`/api/audit/${systemAudit.id}`, { token: restrictedModToken });
  assert.equal(resModSys.status, 200, 'System audit log with null ticketId is accessible to staff with audit.view');
  assert.equal(resModSys.body.data.metadata.sizeBytes, 1048576);
});
