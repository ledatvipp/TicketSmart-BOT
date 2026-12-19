import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTicketSummary, previewTicketSummary, readSummarySource } from '../src/services/ticket-ai-summary.js';
import { createAssistanceGate } from '../src/intelligence/assistance-budget.js';
import { validateSchemaValue } from '../src/intelligence/ai-completion.js';
import { approveSummary, previewSummary } from '../src/api/controllers/ticket-ai-controller.js';
import { getTicketDiagnostics, playgroundProvider } from '../src/api/controllers/aiProviderController.js';
import ticketRoutes from '../src/api/routes/tickets.js';
import { publicTicketPayload } from '../src/api/security/policyCore.js';
import { attachSocket, emit } from '../src/lib/realtime.js';
import { prisma } from '../src/lib/db.js';
import { generateAccessToken } from '../src/api/middleware/auth.js';
import { getTicketByChannel, getTicketById, getTickets } from '../src/api/controllers/ticketController.js';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';

const user = { discordId: 'staff-one', username: 'Staff', role: 'SENIOR', allowedOptions: ['allowed'] };
const scope = { optionId: { in: ['allowed'] } };
const ticketId = 'ticket-one';
const guildId = 'unit-guild';
const runtime = { provider: 'minimax', model: 'MiniMax-M3', guildId, purpose: 'ticket-summary', keyFingerprint: 'fixture-fingerprint' };
const usage = { inputTokens: 10, outputTokens: 20, totalTokens: 30, reasoningTokens: 0 };
function fixture({ auditFails = false, missing = false } = {}) {
  const messages = Array.from({ length: 12 }, (_, index) => ({ id: `message-${index + 2}`, authorId: 'creator', isBot: false, isInternal: index === 5, content: `Evidence ${index + 2}`, timestamp: `2026-10-10T00:${String(index + 2).padStart(2, '0')}:00.000Z` })).reverse();
  const first = { id: 'message-1', authorId: 'creator', isBot: false, isInternal: false, content: 'Initial password=private-password person@example.com', timestamp: '2026-10-10T00:01:00.000Z' };
  let state = { ticket: { id: ticketId, ticketNum: 12, creatorId: 'creator', optionId: 'allowed', type: 'Support', status: 'claimed', priority: 'normal', formData: 'email=person@example.com', aiSummary: 'Prior summary', messageCount: 40, lastMessageAt: '2026-10-10T00:13:00.000Z', _count: { messages: 40 }, messages }, first, audits: [] };
  const calls = [];
  const models = (getState, transactional = false) => ({
    ticket: {
      findFirst: async query => { calls.push({ model: 'ticket.read', query, transactional }); return missing ? null : structuredClone(getState().ticket); },
      update: async query => { assert.equal(transactional, true, 'write must occur in transaction'); calls.push({ model: 'ticket.update', query, transactional }); Object.assign(getState().ticket, query.data); return structuredClone(getState().ticket); },
    },
    message: { findFirst: async query => { calls.push({ model: 'message.read', query, transactional }); return structuredClone(getState().first); } },
    auditLog: { create: async query => { assert.equal(transactional, true, 'audit must share transaction'); calls.push({ model: 'audit.create', query, transactional }); if (auditFails) throw new Error('Audit storage unavailable'); getState().audits.push(structuredClone(query.data)); return query.data; } },
  });
  const db = {
    ...models(() => state),
    guildConfig: { findUnique: async query => { calls.push({ model: 'config.read', query }); return { guildId, aiAdminOnly: false, miniMaxThinkingEnabled: true, openRouterReasoningEnabled: true }; } },
    $transaction: async callback => { calls.push({ model: 'transaction.begin' }); const pending = structuredClone(state); const result = await callback(models(() => pending, true)); state = pending; calls.push({ model: 'transaction.commit' }); return result; },
  };
  return { db, calls, get state() { return state; } };
}
function preview(f, overrides = {}) {
  return previewTicketSummary({ ticketId, user, guildId, db: f.db, gate: createAssistanceGate(), resolveRuntime: async () => runtime, complete: async () => ({ data: { summary: 'Verified request; staff is investigating.' }, usage, modelUsed: runtime.model }), ...overrides });
}
function apply(f, result, overrides = {}) { return applyTicketSummary({ ticketId, user, guildId, db: f.db, previewToken: result.previewToken, confirm: true, ...overrides }); }
function responseFixture() { return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } }; }

test('summary source is scoped and contains the first message plus newest bounded chronological history', async () => {
  const f = fixture();
  const source = await readSummarySource(ticketId, user, f.db);
  assert.deepEqual(f.calls[0].query.where, { AND: [{ id: ticketId }, scope] });
  assert.equal(f.calls[0].query.select.messages.take, 12);
  assert.deepEqual(f.calls[0].query.select.messages.orderBy, [{ timestamp: 'desc' }, { id: 'desc' }]);
  assert.deepEqual(f.calls[1].query.where, { ticketId });
  assert.deepEqual(f.calls[1].query.orderBy, [{ timestamp: 'asc' }, { id: 'asc' }]);
  assert.equal(source.context.totalMessages, 40);
  assert.equal(source.context.sampleMessages, 13);
  assert.match(source.context.scope, /không phải toàn bộ/);
  assert.match(source.context.messages[0].text, /Initial/);
  assert.equal(source.context.messages.at(-1).text, 'Evidence 13');
  assert.equal(JSON.stringify(source.context).includes('private-password'), false);
  assert.equal(JSON.stringify(source.context).includes('person@example.com'), false);
  f.state.first = structuredClone(f.state.ticket.messages.at(-1));
  assert.equal((await readSummarySource(ticketId, user, f.db)).context.sampleMessages, 12);
});

test('preview does not write and requests a strict short summary with reasoning disabled', async () => {
  const f = fixture();
  let completion;
  const result = await preview(f, {
    resolveRuntime: async (config, options) => { assert.equal(config.miniMaxThinkingEnabled, false); assert.equal(config.openRouterReasoningEnabled, false); assert.equal(options.purpose, 'ticket-summary'); return runtime; },
    complete: async options => { completion = options; return { data: { summary: 'Verified status password=private-password person@example.com' }, usage, modelUsed: runtime.model }; },
  });
  assert.equal(f.calls.some(call => /update|audit|transaction/.test(call.model)), false);
  assert.equal(f.state.ticket.aiSummary, 'Prior summary');
  assert.equal(completion.maxTokens, 900);
  assert.equal(completion.retries, 0);
  assert.equal(completion.disableReasoning, true);
  assert.equal(completion.config.miniMaxThinkingEnabled, false);
  assert.equal(completion.config.openRouterReasoningEnabled, false);
  assert.equal(completion.schema.additionalProperties, false);
  assert.deepEqual(completion.schema.required, ['summary']);
  for (const invalid of [{}, { summary: '' }, { summary: 'x'.repeat(1801) }, { summary: 'ok', extra: 'invented' }, { summary: 3 }]) assert.throws(() => validateSchemaValue(invalid, completion.schema), /schema/);
  assert.ok(result.inputBytes <= 16000);
  assert.equal(result.outputTokenLimit, 900);
  assert.deepEqual(result.usage, usage);
  assert.equal(result.summary.includes('private-password'), false);
  assert.equal(result.summary.includes('person@example.com'), false);
  assert.match(result.previewToken, /^[\w-]+\.[\w-]+$/);
});

test('admin-only summary rejects non-admin staff before model access even with explicit config permission', async () => {
  for (const config of [{}, { aiAdminOnly: true }]) {
    for (const actor of [user, { ...user, role: 'MOD', permissions: { 'config.manage': true, 'ticket.viewInternal': true } }]) {
      const f = fixture();
      f.db.guildConfig.findUnique = async () => ({ guildId, ...config });
      let runtimeCalls = 0, modelCalls = 0;
      await assert.rejects(preview(f, { user: actor, resolveRuntime: async () => { runtimeCalls++; return runtime; }, complete: async () => { modelCalls++; assert.fail('Forbidden summary model call'); } }), { statusCode: 403 });
      assert.equal(runtimeCalls, 0); assert.equal(modelCalls, 0);
      assert.equal(f.state.ticket.aiSummary, 'Prior summary');
    }
  }
  const f = fixture();
  f.db.guildConfig.findUnique = async () => ({ guildId, aiAdminOnly: true });
  assert.ok((await preview(f, { user: { ...user, role: 'ADMIN' } })).previewToken);
});

test('large multibyte transcript remains valid JSON and retains newest evidence in preview context', async () => {
  const f = fixture();
  f.state.ticket.formData = 'ế'.repeat(10000);
  f.state.first.content = 'Initial evidence ' + 'ế'.repeat(10000);
  for (const row of f.state.ticket.messages) row.content = 'Evidence ' + '😀'.repeat(10000);
  f.state.ticket.messages[0].content = 'Newest critical evidence ' + '😀'.repeat(10000);
  let suppliedContext;
  const result = await preview(f, { complete: async options => {
    suppliedContext = JSON.parse(options.messages.at(-1).content.split('\n').slice(1).join('\n'));
    return { data: { summary: 'Verified status' }, usage, modelUsed: runtime.model };
  } });
  assert.ok(result.inputBytes <= 16000);
  assert.equal(suppliedContext.messages.length, 13);
  assert.match(suppliedContext.messages.at(-1).text, /^Newest critical evidence/);
  assert.match(suppliedContext.messages[0].text, /^Initial evidence/);
  assert.equal(JSON.stringify(suppliedContext).includes('\uFFFD'), false);
});

test('preview cache keys bind source, current ACL, actor and provider credential', async () => {
  const f = fixture();
  const keys = [];
  const gate = async options => { keys.push({ actor: options.actorKey, key: options.cacheKey }); return options.execute(); };
  const base = { gate };
  await preview(f, base);
  await preview(f, base);
  assert.equal(keys[0].key, keys[1].key);
  await preview(f, { ...base, user: { ...user, allowedOptions: ['allowed', 'other'] } });
  await preview(f, { ...base, user: { ...user, discordId: 'staff-two' } });
  await preview(f, { ...base, resolveRuntime: async () => ({ ...runtime, keyFingerprint: 'rotated' }) });
  f.state.ticket.messages[0].content += ' Changed evidence';
  await preview(f, base);
  assert.equal(new Set([keys[0].key, ...keys.slice(2).map(row => row.key)]).size, 5);
  assert.notEqual(keys[0].actor, keys[3].actor);
});

test('private permission failures and an inaccessible ticket stop before reading extra data', async () => {
  const forbiddenDb = new Proxy({}, { get() { throw new Error('Unexpected database query'); } });
  await assert.rejects(readSummarySource(ticketId, { ...user, role: 'VIEWER' }, forbiddenDb), { statusCode: 403 });
  await assert.rejects(previewTicketSummary({ ticketId, user: { ...user, permissions: { 'ticket.viewInternal': false } }, guildId, db: forbiddenDb }), { statusCode: 403 });
  await assert.rejects(applyTicketSummary({ ticketId, user: { ...user, role: 'MOD' }, guildId, confirm: true, previewToken: 'invalid', db: forbiddenDb }), { statusCode: 403 });
  const f = fixture({ missing: true });
  await assert.rejects(preview(f), { statusCode: 404 });
  assert.deepEqual(f.calls.map(call => call.model), ['ticket.read']);
});

test('missing provider and failed generation never mutate the existing summary', async () => {
  const f = fixture();
  await assert.rejects(preview(f, { resolveRuntime: async () => null, complete: async () => assert.fail('Provider absent') }), { statusCode: 400 });
  await assert.rejects(preview(f, { complete: async () => { throw Object.assign(new Error('Provider unavailable'), { statusCode: 502 }); } }), { statusCode: 502 });
  await assert.rejects(preview(f, { complete: async () => ({ data: { summary: ' ' }, usage }) }), { statusCode: 502 });
  assert.equal(f.state.ticket.aiSummary, 'Prior summary');
  assert.equal(f.calls.some(call => /update|audit|transaction/.test(call.model)), false);
});

test('approval requires explicit confirmation and rejects changed signed content before mutation', async () => {
  const f = fixture();
  const result = await preview(f);
  await assert.rejects(apply(f, result, { confirm: false }), { statusCode: 400 });
  const [payload, signature] = result.previewToken.split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  claims.summary = 'Tampered summary';
  const tampered = `${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${signature}`;
  await assert.rejects(apply(f, result, { previewToken: tampered }), { statusCode: 400 });
  await assert.rejects(apply(f, result, { previewToken: `${result.previewToken}.extra` }), { statusCode: 400 });
  assert.equal(f.calls.some(call => call.model === 'transaction.begin'), false);
  assert.equal(f.state.ticket.aiSummary, 'Prior summary');
});

test('approval token cannot be reused for another actor, guild or ticket', async () => {
  const f = fixture();
  const result = await preview(f);
  for (const overrides of [{ user: { ...user, discordId: 'staff-two' } }, { guildId: 'other-guild' }, { ticketId: 'other-ticket' }]) await assert.rejects(apply(f, result, overrides), { statusCode: 403 });
  assert.equal(f.calls.some(call => call.model === 'transaction.begin'), false);
});

test('expired approval is rejected before the transaction starts', async () => {
  const f = fixture();
  const result = await preview(f);
  const originalNow = Date.now;
  try {
    Date.now = () => new Date(result.expiresAt).getTime() + 1;
    await assert.rejects(apply(f, result), { statusCode: 409 });
  } finally { Date.now = originalNow; }
  assert.equal(f.calls.some(call => call.model === 'transaction.begin'), false);
});

test('new messages, prior summary edits and current option access revoke approval', async () => {
  for (const mutate of [state => { state.ticket.messages[0].content += 'new evidence'; }, state => { state.ticket.aiSummary = 'Changed by another staff'; }, state => { state.ticket._count.messages++; }, state => { state.ticket.lastMessageAt = '2026-10-11'; }]) {
    const f = fixture();
    const result = await preview(f);
    mutate(f.state);
    await assert.rejects(apply(f, result), { statusCode: 409 });
    assert.equal(f.calls.some(call => call.model === 'ticket.update'), false);
  }
  const f = fixture();
  const result = await preview(f);
  f.db.$transaction = async callback => callback({ ticket: { findFirst: async query => { assert.deepEqual(query.where, { AND: [{ id: ticketId }, { optionId: { in: [] } }] }); return null; } } });
  await assert.rejects(apply(f, result, { user: { ...user, allowedOptions: [] } }), { statusCode: 404 });
});

test('approved save rechecks source, updates only summary and writes audit in one transaction', async () => {
  const f = fixture();
  const result = await preview(f);
  const saved = await apply(f, result);
  assert.equal(saved.aiSummary, result.summary);
  assert.equal(f.state.ticket.aiSummary, result.summary);
  const events = f.calls.slice(f.calls.findIndex(call => call.model === 'transaction.begin'));
  assert.deepEqual(events.map(call => call.model), ['transaction.begin', 'ticket.read', 'message.read', 'ticket.update', 'audit.create', 'transaction.commit']);
  assert.deepEqual(events[3].query, { where: { id: ticketId }, data: { aiSummary: result.summary } });
  const audit = f.state.audits[0];
  assert.equal(audit.action, 'ticket.ai-summary.approve');
  assert.equal(audit.actorId, user.discordId);
  assert.equal(audit.ticketId, ticketId);
  const metadata = JSON.parse(audit.metadata);
  assert.match(metadata.sourceFingerprint, /^[a-f0-9]{64}$/);
  assert.match(metadata.summaryHash, /^[a-f0-9]{64}$/);
  assert.equal(audit.metadata.includes(result.summary), false);
  await assert.rejects(apply(f, result), { statusCode: 409 });
});

test('audit storage failure aborts the summary transaction', async () => {
  const f = fixture({ auditFails: true });
  const result = await preview(f);
  await assert.rejects(apply(f, result), /Audit storage unavailable/);
  assert.equal(f.state.ticket.aiSummary, 'Prior summary');
  assert.equal(f.state.audits.length, 0);
  assert.equal(f.calls.some(call => call.model === 'transaction.commit'), false);
});

test('summary routes require dashboard authentication and deny missing internal or write permissions', async () => {
  const route = path => ticketRoutes.stack.find(layer => layer.route?.path === path).route;
  for (const path of ['/:id/ai-summary/preview', '/:id/ai-summary/approve']) {
    const current = route(path);
    assert.equal(current.methods.post, true);
    const unauthenticated = responseFixture();
    let nextCalled = false;
    current.stack[0].handle({ headers: {} }, unauthenticated, () => { nextCalled = true; });
    await Promise.resolve();
    assert.equal(unauthenticated.statusCode, 401);
    assert.equal(nextCalled, false);
    const noInternal = responseFixture();
    current.stack[2].handle({ user: { ...user, permissions: { 'ticket.viewInternal': false } } }, noInternal, () => assert.fail('Internal permission should block'));
    assert.equal(noInternal.statusCode, 403);
  }
  const noWrite = responseFixture();
  route('/:id/ai-summary/approve').stack[1].handle({ user: { ...user, role: 'MOD' } }, noWrite, () => assert.fail('Workflow permission should block'));
  assert.equal(noWrite.statusCode, 403);
});

test('controllers return validation errors without requiring database or a provider', async () => {
  const originalGuild = process.env.GUILD_ID;
  try {
    delete process.env.GUILD_ID;
    for (const controller of [previewSummary, approveSummary]) {
      let forwarded;
      await controller({ params: { id: ticketId }, user, body: {} }, { json() { assert.fail('Should forward missing guild error'); } }, error => { forwarded = error; });
      assert.equal(forwarded.statusCode, 400);
    }
    const invalidTicket = responseFixture();
    await getTicketDiagnostics({ params: { ticketNum: 'not-a-number' }, user }, invalidTicket);
    assert.equal(invalidTicket.statusCode, 400);
    const invalidProvider = responseFixture();
    await playgroundProvider({ params: { provider: 'unsupported' }, body: {}, user }, invalidProvider);
    assert.equal(invalidProvider.statusCode, 400);
    assert.equal(invalidProvider.body.success, false);
  } finally { if (originalGuild === undefined) delete process.env.GUILD_ID; else process.env.GUILD_ID = originalGuild; }
});

test('public ticket projection omits internal summary and notes without mutating the original', () => {
  const internal = { id: ticketId, optionId: 'allowed', status: 'open', note: 'Internal staff note', aiSummary: 'Private summary', option: { id: 'allowed', name: 'Support' } };
  const before = structuredClone(internal);
  const visible = publicTicketPayload(internal);
  assert.equal(Object.hasOwn(visible, 'note'), false);
  assert.equal(Object.hasOwn(visible, 'aiSummary'), false);
  assert.equal(visible.status, 'open');
  assert.deepEqual(visible.option, internal.option);
  assert.deepEqual(internal, before);
  assert.notEqual(visible, internal);
  assert.equal(publicTicketPayload(null), null);
  const move = { ticketId, ticket: internal, move: { fromOptionId: 'previous', toOptionId: 'allowed' } };
  const movedPublic = publicTicketPayload(move);
  assert.equal(Object.hasOwn(movedPublic.ticket, 'note'), false);
  assert.equal(Object.hasOwn(movedPublic.ticket, 'aiSummary'), false);
  assert.deepEqual(movedPublic.move, move.move);
  assert.equal(move.ticket, internal);
  assert.deepEqual(internal, before);
});

test('ticket detail, channel and list controllers redact internal data for current viewer permissions', async () => {
  const originalFindFirst = prisma.ticket.findFirst;
  const originalFindMany = prisma.ticket.findMany;
  const originalCount = prisma.ticket.count;
  const stored = { id: ticketId, ticketNum: 12, channelId: '123456789012345678', optionId: 'allowed', status: 'open', note: 'Internal note', aiSummary: 'Private summary', messages: [] };
  const queries = [];
  try {
    prisma.ticket.findFirst = async query => { queries.push(query); return structuredClone(stored); };
    prisma.ticket.findMany = async query => { queries.push(query); return [structuredClone(stored)]; };
    prisma.ticket.count = async () => 1;
    for (const viewer of [{ ...user, role: 'VIEWER' }, { ...user, permissions: { 'ticket.viewInternal': false, 'ticket.exportInternal': false } }]) {
      for (const controller of [getTicketById, getTicketByChannel, getTickets]) {
        const res = responseFixture();
        await controller({ params: { id: ticketId, channelId: stored.channelId }, query: {}, user: viewer, authKind: 'user' }, res);
        assert.equal(res.statusCode, 200);
        const ticket = controller === getTickets ? res.body.data.tickets[0] : res.body.data;
        assert.equal(Object.hasOwn(ticket, 'aiSummary'), false);
        assert.equal(Object.hasOwn(ticket, 'note'), false);
      }
    }
    assert.deepEqual(queries[0].include.messages.where, { isInternal: false });
    for (const allowed of [{ ...user, authKind: 'user' }, { discordId: 'bot', role: 'BOT', authKind: 'bot' }]) {
      const res = responseFixture();
      await getTicketById({ params: { id: ticketId }, user: allowed, authKind: allowed.authKind }, res);
      assert.equal(res.body.data.aiSummary, stored.aiSummary);
      assert.equal(res.body.data.note, stored.note);
    }
    assert.equal(stored.aiSummary, 'Private summary');
  } finally {
    prisma.ticket.findFirst = originalFindFirst;
    prisma.ticket.findMany = originalFindMany;
    prisma.ticket.count = originalCount;
  }
});

test('Socket.IO public ticket rooms redact summary while approved internal updates reach internal room only', { timeout: 10000 }, async () => {
  const requireWeb = createRequire(new URL('../src/web/package.json', import.meta.url));
  const { io: connect } = await import(pathToFileURL(requireWeb.resolve('socket.io-client')).href);
  const originalSecret = process.env.JWT_SECRET;
  const originalStaffRead = prisma.staff.findUnique;
  const originalTicketRead = prisma.ticket.findFirst;
  const server = createServer();
  const sockets = [];
  let io;
  try {
    process.env.JWT_SECRET = 'unit-socket-jwt-credential-with-at-least-32-characters';
    const actors = [{ ...user, discordId: 'viewer', role: 'VIEWER' }, user];
    prisma.staff.findUnique = async query => structuredClone(actors.find(actor => actor.discordId === query.where.discordId));
    prisma.ticket.findFirst = async query => { assert.equal(JSON.stringify(query.where).includes('allowed'), true); return { id: ticketId, optionId: 'allowed' }; };
    io = attachSocket(server);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const received = [[], []];
    for (const [index, actor] of actors.entries()) {
      const socket = connect(`http://127.0.0.1:${server.address().port}`, { path: '/socket.io', transports: ['websocket'], reconnection: false, auth: { token: generateAccessToken({ discordId: actor.discordId }) } });
      sockets.push(socket);
      socket.on('ticket:updated', value => received[index].push(value));
      socket.on('ticket:moved', value => received[index].push({ ...value, observedEvent: 'ticket:moved' }));
      await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
      assert.deepEqual(await socket.emitWithAck('ticket:subscribe', ticketId), { ok: true });
    }
    const barrier = marker => {
      const arrivals = sockets.map(socket => new Promise(resolve => {
        const listener = payload => { if (payload.marker !== marker) return; socket.off('ticket:updated', listener); resolve(); };
        socket.on('ticket:updated', listener);
      }));
      emit('ticket:updated', { id: ticketId, optionId: 'allowed', marker });
      return Promise.all(arrivals);
    };
    const publicEvent = { id: ticketId, optionId: 'allowed', status: 'claimed', aiSummary: 'PRIVATE_GENERAL_SUMMARY', note: 'PRIVATE_GENERAL_NOTE' };
    emit('ticket:updated', publicEvent);
    await barrier('public-event-complete');
    assert.equal(received[0].some(value => Object.hasOwn(value, 'aiSummary') || Object.hasOwn(value, 'note')), false);
    const privateGeneral = received[1].find(value => value.aiSummary === publicEvent.aiSummary);
    assert.ok(privateGeneral);
    assert.equal(publicEvent.aiSummary, 'PRIVATE_GENERAL_SUMMARY');
    const moved = { ticketId, optionId: 'allowed', ticket: { id: ticketId, status: 'claimed', note: 'PRIVATE_MOVED_NOTE', aiSummary: 'PRIVATE_MOVED_SUMMARY' }, move: { fromOptionId: 'old', toOptionId: 'allowed' } };
    emit('ticket:moved', moved);
    emit('ticket:updated', { id: ticketId, optionId: 'allowed', note: 'PRIVATE_NOTE_ONLY_UPDATE' });
    await barrier('move-and-note-complete');
    const viewerMove = received[0].find(value => value.observedEvent === 'ticket:moved');
    assert.equal(viewerMove.ticket.status, 'claimed');
    assert.equal(Object.hasOwn(viewerMove.ticket, 'note'), false);
    assert.equal(Object.hasOwn(viewerMove.ticket, 'aiSummary'), false);
    assert.equal(JSON.stringify(received[0]).includes('PRIVATE_'), false);
    assert.ok(received[1].find(value => value.ticket?.aiSummary === 'PRIVATE_MOVED_SUMMARY'));
    assert.ok(received[1].find(value => value.note === 'PRIVATE_NOTE_ONLY_UPDATE'));
    assert.equal(moved.ticket.aiSummary, 'PRIVATE_MOVED_SUMMARY');
    received[0].length = 0;
    received[1].length = 0;
    emit('ticket:updated', { id: ticketId, optionId: 'allowed', aiSummary: 'APPROVED_PRIVATE_SUMMARY', isInternal: true });
    await barrier('internal-event-complete');
    assert.equal(received[0].some(value => value.isInternal || value.aiSummary), false);
    assert.ok(received[1].find(value => value.aiSummary === 'APPROVED_PRIVATE_SUMMARY' && value.isInternal === true));
  } finally {
    for (const socket of sockets) socket.disconnect();
    if (io) await new Promise(resolve => io.close(resolve));
    else if (server.listening) await new Promise(resolve => server.close(resolve));
    prisma.staff.findUnique = originalStaffRead;
    prisma.ticket.findFirst = originalTicketRead;
    if (originalSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = originalSecret;
  }
});

test('AI response renderer treats provider HTML and event attributes as text while rendering safe formatting', async () => {
  const requireWeb = createRequire(new URL('../src/web/package.json', import.meta.url));
  const { createSSRApp } = requireWeb('vue');
  const { renderToString } = requireWeb('@vue/server-renderer');
  const source = await readFile(new URL('../src/web/src/components/AiResponseText.vue', import.meta.url), 'utf8');
  const script = source.match(/<script>([\s\S]*?)<\/script>/)[1].replace("from 'vue'", `from ${JSON.stringify(pathToFileURL(requireWeb.resolve('vue')).href)}`);
  const { default: component } = await import(`data:text/javascript,${encodeURIComponent(script)}`);
  const providerText = '# Status\n**verified** `command`\n<img src=x onerror="run()"><script>run()</script>\n```html\n<svg onload="run()">\n```';
  const html = await renderToString(createSSRApp(component, { text: providerText }));
  assert.match(html, /<h2>Status<\/h2>/);
  assert.match(html, /<strong>verified<\/strong>/);
  assert.match(html, /<code>command<\/code>/);
  for (const unsafe of ['<img', '<script', '<svg']) assert.equal(html.includes(unsafe), false);
  for (const tag of html.matchAll(/<[^>]+>/g)) assert.doesNotMatch(tag[0], /\son(?:error|load)=/);
  assert.match(html, /&lt;img/);
  assert.match(html, /<pre><code>&lt;svg/);
});
