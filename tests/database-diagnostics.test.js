import test from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '../src/generated/client/index.js';
import { getDataDbFilePath, getFullDatabaseOverview, getTableSampleData } from '../src/intelligence/database-inspector.js';
import { performSystemAudit, diagnoseSingleTicket } from '../src/intelligence/system-diagnostics.js';

const scopedUser = { role: 'MOD', allowedOptions: 'support' };
const admin = { role: 'ADMIN' };
const deniedDb = new Proxy({}, { get() { throw new Error('Denied request touched DB'); } });

// All records live only in this test. Prisma operations are dependency injected;
// the production singleton is never connected or queried.
function fixture() {
  const calls = [];
  const at = new Date('2026-10-09T10:00:00Z');
  const ticketRows = Array.from({ length: 46 }, (_, index) => ({
    id: `t${index + 1}`, ticketNum: index + 1, optionId: index < 45 ? 'support' : 'private',
    creatorId: 'creator', creatorName: index < 45 ? 'Player' : 'OUT_OF_SCOPE', status: 'open',
    claimerId: null, priority: 'normal', type: 'Support', openedAt: at, closedAt: null,
    slaBreachedAt: null, option: { name: 'Support' }, clusterKey: 'smp', claimerName: null,
    note: 'PRIVATE_NOTE', formData: 'PRIVATE_FORM',
  }));
  const messageRows = Array.from({ length: 42 }, (_, index) => ({
    id: `m${String(index + 1).padStart(2, '0')}`, ticketId: index < 41 ? 't1' : 't46',
    authorId: 'creator', authorName: 'Player', content: index === 40 ? 'nạp tiền password=TOPSECRET user@example.com' : `message ${index + 1}`,
    timestamp: at, isBot: false, isInternal: false, attachments: 'PRIVATE_ATTACHMENT',
  }));
  const ratingRows = Array.from({ length: 31 }, (_, index) => ({ id: `r${index}`, ticketId: index < 30 ? 't1' : 't46', score: 2,
    comment: 'otp: 123456 user@example.com', staffName: 'Staff', createdAt: at }));
  const data = { ticket: ticketRows, message: messageRows, rating: ratingRows, guildConfig: [{ guildId: 'guild', aiProvider: 'minimax', aiChatConfig: 'secret', slaNormalMinutes: 240 }], auditLog: [], cluster: [], option: [], faq: [], cannedResponse: [] };
  function matches(row, where = {}) {
    return Object.entries(where).every(([key, value]) => {
      if (key === 'AND') return value.every((entry) => matches(row, entry));
      if (key === 'ticket') return matches(ticketRows.find((entry) => entry.id === row.ticketId), value.is);
      if (value && typeof value === 'object' && !(value instanceof Date)) {
        if ('in' in value) return value.in.includes(row?.[key]);
        if ('not' in value) return row?.[key] !== value.not;
        if ('lte' in value) return row?.[key] <= value.lte;
      }
      return row?.[key] === value;
    });
  }
  function project(row, select) {
    return Object.fromEntries(Object.entries(select).map(([key, shape]) => {
      if (shape === true) return [key, row[key]];
      if (key === 'messages') return [key, list('message', { ...shape, where: { ticketId: row.id } })];
      if (key === 'rating') return [key, project(ratingRows.find((entry) => entry.ticketId === row.id), shape.select)];
      if (key === 'ticket') return [key, project(ticketRows.find((entry) => entry.id === row.ticketId), shape.select)];
      return [key, row[key] && project(row[key], shape.select)];
    }));
  }
  function list(model, args = {}) {
    let rows = data[model].filter((row) => matches(row, args.where));
    const order = args.orderBy ? (Array.isArray(args.orderBy) ? args.orderBy : [args.orderBy]) : [];
    rows = rows.toSorted ? rows.toSorted(compare) : [...rows].sort(compare);
    function compare(a, b) {
      for (const field of order) {
        const [key, direction] = Object.entries(field)[0];
        if (a[key] < b[key]) return direction === 'asc' ? -1 : 1;
        if (a[key] > b[key]) return direction === 'asc' ? 1 : -1;
      }
      return 0;
    }
    if (args.take) rows = rows.slice(0, args.take);
    return args.select ? rows.map((row) => project(row, args.select)) : rows;
  }
  const db = Object.fromEntries(Object.keys(data).map((model) => [model, Object.fromEntries(['count', 'findMany', 'findFirst', 'findUnique', 'groupBy'].map((method) => [method, async (args = {}) => {
    calls.push({ model, method, args });
    if (method === 'count') return data[model].filter((row) => matches(row, args.where)).length;
    if (method === 'groupBy') {
      const groups = new Map();
      for (const row of data[model].filter((entry) => matches(entry, args.where))) {
        const key = JSON.stringify(args.by.map((field) => row[field]));
        const group = groups.get(key) || { ...Object.fromEntries(args.by.map((field) => [field, row[field]])), _count: { id: 0 } };
        group._count.id++;
        groups.set(key, group);
      }
      return [...groups.values()].filter((row) => !args.having || row._count.id > args.having.id._count.gt).slice(0, args.take || Infinity);
    }
    const rows = list(model, args);
    return method === 'findMany' ? rows : rows[0] || null;
  }]))]));
  return { db, calls };
}

test('credential/auth/unknown tables are denied before touching any database', async () => {
  for (const table of ['AiProviderCredential', 'LocalAccount', 'RefreshToken', 'Staff', 'Webhook', 'PushSubscription', '__proto__', 'Ticket"; DROP TABLE Ticket']) {
    await assert.rejects(getTableSampleData(table, 5, { user: admin, db: deniedDb }), { code: 'TABLE_NOT_ALLOWED', statusCode: 400 });
  }
  for (const user of [undefined, { role: 'VIEWER' }, { role: 'MOD', permissions: { 'ticket.viewInternal': false } }]) {
    await assert.rejects(getFullDatabaseOverview({ user, db: deniedDb }), { code: 'FORBIDDEN', statusCode: 403 });
    await assert.rejects(getTableSampleData('Ticket', 5, { user, db: deniedDb }), { code: 'FORBIDDEN', statusCode: 403 });
    await assert.rejects(performSystemAudit({ user, db: deniedDb }), { code: 'FORBIDDEN' });
    await assert.rejects(diagnoseSingleTicket(1, { user, db: deniedDb }), { code: 'FORBIDDEN' });
  }
  for (const table of ['GuildConfig', 'AuditLog', 'Cluster', 'Option', 'Faq', 'CannedResponse']) {
    await assert.rejects(getTableSampleData(table, 5, { user: scopedUser, db: deniedDb }), { code: 'FORBIDDEN' });
    await assert.rejects(getTableSampleData(table, 5, { user: { role: 'BOT' }, db: deniedDb }), { code: 'FORBIDDEN' });
  }
});

test('overview counts only authorized catalog and exposes no filesystem paths', async () => {
  const { db, calls } = fixture();
  const result = await getFullDatabaseOverview({ user: scopedUser, guildId: 'guild', db });
  assert.deepEqual(result.tables, [{ name: 'Ticket', count: 45 }, { name: 'Message', count: 41 }, { name: 'Rating', count: 30 }]);
  assert.equal(result.filePath, null);
  assert.equal(getDataDbFilePath(), null);
  assert.equal(result.fileMetricsAvailable, false);
  assert.equal(result.configSnapshot, null);
  assert.equal(calls.length, 3);
});

test('samples use explicit safe projections, redacted text and scoped accurate totals', async () => {
  const { db, calls } = fixture();
  const messages = await getTableSampleData('Message', 1, { user: scopedUser, db });
  assert.equal(messages.totalRows, 41);
  assert.equal(messages.sampleRows.length, 1);
  assert.match(messages.sampleRows[0].content, /password: \[REDACTED\]/);
  assert.match(messages.sampleRows[0].content, /\[EMAIL\]/);
  assert.ok(!JSON.stringify(messages).includes('TOPSECRET'));
  assert.equal(calls[0].args.select.attachments, undefined);
  const tickets = await getTableSampleData('Ticket', 100, { user: scopedUser, db });
  assert.equal(tickets.sampleRows.length, 25);
  assert.ok(tickets.sampleRows.every((row) => row.creatorName !== 'OUT_OF_SCOPE'));
  assert.equal(tickets.sampleRows[0].note, undefined);
  const config = await getTableSampleData('GuildConfig', 1, { guildId: 'guild', user: admin, db });
  assert.equal(config.sampleRows[0].guildId, 'guild');
  assert.equal(config.sampleRows[0].aiChatConfig, undefined);
});

test('audit reports true totals above row caps without accusing concurrent users of spam', async () => {
  const { db } = fixture();
  const result = await performSystemAudit({ user: scopedUser, db });
  assert.equal(result.stats.totalTickets, 45);
  assert.equal(result.stats.unclaimedCount, 45);
  assert.equal(result.stats.lowRatingsCount, 30);
  assert.equal(result.criticalTickets.length, 10);
  assert.equal(result.lowRatings.length, 10);
  assert.equal(result.multipleActiveUsers[0].openCount, 45);
  assert.ok(result.issues.some((row) => row.code === 'UNCLAIMED_BACKLOG' && row.detail.includes('45/45')));
  assert.ok(!result.issues.some((row) => row.code === 'DUPLICATE_TICKETS'));
  assert.ok(result.lowRatings.every((row) => (row.comment.includes('[OTP]') || row.comment.includes('[REDACTED]')) && !row.comment.includes('123456')));
});

test('single ticket includes latest 30 messages with chronological stable ties and full scoped history totals', async () => {
  const { db, calls } = fixture();
  const result = await diagnoseSingleTicket(1, { user: scopedUser, db });
  assert.equal(result.messages.length, 30);
  assert.equal(result.messages[0].id, 'm12');
  assert.equal(result.messages.at(-1).id, 'm41');
  assert.equal(result.messagesCount, 41);
  assert.equal(result.playerHistory.otherTicketsCount, 44);
  assert.equal(result.playerHistory.recentTickets.length, 5);
  assert.match(result.issueCategory, /chưa xác minh/);
  assert.deepEqual(result.suggestedCommands, []);
  assert.ok(!JSON.stringify(result).includes('TOPSECRET'));
  assert.equal(calls[0].args.select.note, undefined);
  assert.deepEqual(calls[0].args.select.messages.orderBy, [{ timestamp: 'desc' }, { id: 'desc' }]);
  assert.equal(await diagnoseSingleTicket(46, { user: scopedUser, db }), null);
  await assert.rejects(diagnoseSingleTicket('1junk', { user: scopedUser, db }), { statusCode: 400 });
});

test('explicit empty option scope produces zero counts and no ticket details', async () => {
  const { db } = fixture();
  const user = { role: 'MOD', allowedOptions: '!none' };
  assert.ok((await getFullDatabaseOverview({ user, db })).tables.every((row) => row.count === 0));
  assert.equal((await performSystemAudit({ user, db })).stats.totalTickets, 0);
  assert.equal(await diagnoseSingleTicket(1, { user, db }), null);
});

test('all inspector and diagnostic projections reference generated Prisma model fields', async () => {
  const { db, calls } = fixture();
  const tables = ['Ticket', 'Message', 'Rating', 'GuildConfig', 'AuditLog', 'Cluster', 'Option', 'Faq', 'CannedResponse'];
  for (const table of tables) await getTableSampleData(table, 1, { user: admin, guildId: 'guild', db });
  await getFullDatabaseOverview({ user: admin, guildId: 'guild', db });
  await performSystemAudit({ user: scopedUser, db });
  await diagnoseSingleTicket(1, { user: scopedUser, db });
  const models = new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name, model]));
  function validateSelect(modelName, select) {
    const model = models.get(modelName);
    assert.ok(model, `Unknown model ${modelName}`);
    for (const [name, shape] of Object.entries(select)) {
      const field = model.fields.find((entry) => entry.name === name);
      assert.ok(field, `Unknown field ${modelName}.${name}`);
      if (shape !== true) validateSelect(field.type, shape.select);
    }
  }
  for (const call of calls.filter((entry) => entry.args.select)) {
    validateSelect(call.model[0].toUpperCase() + call.model.slice(1), call.args.select);
  }
});
