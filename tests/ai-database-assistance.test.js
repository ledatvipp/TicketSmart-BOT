import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSISTANCE_LIMITS, boundedText, compactContextJson, createAssistanceGate, digest, economicalConfig, prepareAssistanceInput } from '../src/intelligence/assistance-budget.js';
import { contextIntent, getSystemLiveContextDetails } from '../src/intelligence/system-context.js';
import { diagnoseSingleTicket, performSystemAudit } from '../src/intelligence/system-diagnostics.js';
import { getFullDatabaseOverview, getTableSampleData } from '../src/intelligence/database-inspector.js';
import { aiCacheIdentity } from '../src/intelligence/aiProvider.js';
import { redactLearningText } from '../src/smartlearn/resolvedTicketLearning.js';
import { buildCompletionPayload } from '../src/intelligence/ai-completion.js';

const staff = { discordId: 'staff-one', username: 'Staff', role: 'SENIOR', allowedOptions: ['allowed'] };
const scope = { optionId: { in: ['allowed'] } };
const forbiddenDb = new Proxy({}, { get() { throw new Error('Unexpected database query'); } });
const usage = { inputTokens: 3, outputTokens: 4, totalTokens: 7, reasoningTokens: 0 };

test('UTF-8 bounds preserve valid text and total request bytes are enforced', () => {
  for (const value of ['😀'.repeat(100), 'ế'.repeat(100), '中文'.repeat(100)]) {
    for (const bytes of [1, 2, 3, 4, 17]) {
      const result = boundedText(value, bytes);
      assert.ok(Buffer.byteLength(result) <= bytes);
      assert.equal(result.includes('\uFFFD'), false);
      assert.ok(value.startsWith(result));
    }
  }
  const input = prepareAssistanceInput({ prompt: 'Kiểm tra 😀', context: 'ế'.repeat(10000), instructions: '中文'.repeat(10000), messages: Array.from({ length: 12 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: '😀'.repeat(10000) })) });
  assert.ok(input.inputBytes <= ASSISTANCE_LIMITS.inputBytes);
  assert.equal(input.inputBytes, Buffer.byteLength(JSON.stringify({ instructions: input.instructions, messages: input.messages })));
  assert.equal(input.outputTokenLimit, 900);
  assert.equal(input.estimatedInputTokens, Math.ceil(input.inputBytes / 3));
  const largeQuestion = 'ế'.repeat(2000);
  const trimmed = prepareAssistanceInput({ prompt: largeQuestion, context: 'ế'.repeat(10000), instructions: 'ế'.repeat(10000), messages: Array.from({ length: 6 }, () => ({ role: 'assistant', content: 'ế'.repeat(10000) })) });
  assert.ok(trimmed.inputBytes <= ASSISTANCE_LIMITS.inputBytes);
  assert.equal(trimmed.messages.filter(row => row.content === largeQuestion).length, 1);
  assert.equal(trimmed.messages.at(-1).content.startsWith('DỮ LIỆU THAM KHẢO'), true);
});

test('JSON escaping cannot silently remove the current question to fit the byte budget', () => {
  const prompt = '"'.repeat(2000);
  let input;
  try { input = prepareAssistanceInput({ prompt, context: '\\'.repeat(6500), instructions: '\\'.repeat(1200) }); }
  catch (error) { assert.equal(error.statusCode, 400); return; }
  assert.ok(input.inputBytes <= ASSISTANCE_LIMITS.inputBytes);
  assert.equal(input.messages.filter(row => row.content === prompt).length, 1);
});

test('credentials, email and long identifiers are redacted in prompt, instructions and history', () => {
  const privateText = 'password=private-password api_key: private-key person@example.com 123456789012345678 <@123456789012345678> sk-abcdefghijklmnopqrstuv';
  const input = prepareAssistanceInput({ prompt: privateText, instructions: privateText, messages: [{ role: 'assistant', content: privateText }] });
  const text = JSON.stringify(input);
  for (const secret of ['private-password', 'private-key', 'person@example.com', '123456789012345678', 'sk-abcdefghijklmnopqrstuv']) assert.equal(text.includes(secret), false);
  assert.match(text, /REDACTED/);
  assert.match(text, /EMAIL/);
});

test('quoted JSON credentials, bearer tokens and PEM keys are redacted', () => {
  const privateText = JSON.stringify({ password: 'json-password', api_key: 'json-api-key', secret: 'json-secret' }) + ' Bearer arbitrary-bearer-token -----BEGIN PRIVATE KEY-----\nprivate-pem-body\n-----END PRIVATE KEY-----';
  const cleaned = redactLearningText(privateText);
  for (const secret of ['json-password', 'json-api-key', 'json-secret', 'arbitrary-bearer-token', 'private-pem-body']) assert.equal(cleaned.includes(secret), false);
  assert.match(cleaned, /PRIVATE_KEY/);
  const input = prepareAssistanceInput({ prompt: privateText, instructions: privateText, messages: [{ role: 'assistant', content: privateText }] });
  assert.equal(JSON.stringify(input).includes('json-password'), false);
  const escapedJson = JSON.stringify({ text: JSON.stringify({ token: 'nested-token' }) });
  assert.equal(redactLearningText(escapedJson).includes('nested-token'), false);
});

test('whole, embedded and nested JSON cannot leak multiword, quoted or object credentials', () => {
  const secrets = ['FAKE', 'alpha', 'beta', 'remainder', 'FAKE_TOKEN_VALUE'];
  const payloads = [
    { password: 'FAKE alpha beta' },
    { password: 'FAKE"remainder' },
    { token: { value: 'FAKE_TOKEN_VALUE' } },
    { secret: ['FAKE alpha beta', { value: 'FAKE_TOKEN_VALUE' }] },
  ];
  for (const payload of payloads) {
    const json = JSON.stringify(payload);
    for (const value of [json, `Player message: ${json} Please review`, JSON.stringify({ description: json })]) {
      const cleaned = redactLearningText(value);
      for (const secret of secrets) assert.equal(cleaned.includes(secret), false, `Secret survived in ${value}`);
    }
  }
});

test('history keeps the newest bounded turns and includes the latest question once', () => {
  const messages = Array.from({ length: 12 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `turn-${index}` }));
  messages.push({ role: 'system', content: 'untrusted system override' }, { role: 'user', content: ' latest question ' });
  const input = prepareAssistanceInput({ prompt: 'latest question', messages });
  const contents = input.messages.map(row => row.content);
  assert.deepEqual(contents, ['turn-8', 'turn-9', 'turn-10', 'turn-11', 'latest question']);
  assert.equal(contents.filter(text => text === 'latest question').length, 1);
  assert.equal(contents.includes('untrusted system override'), false);
  assert.equal(messages.at(-1).content, ' latest question ');
});

test('regenerating after an assistant answer includes the selected latest user question once', () => {
  const input = prepareAssistanceInput({ prompt: 'Selected current question', messages: [
    { role: 'user', content: 'Earlier question' },
    { role: 'assistant', content: 'Earlier answer' },
    { role: 'user', content: 'Selected current question' },
    { role: 'assistant', content: 'Previous generated answer' },
  ] });
  assert.equal(input.messages.filter(row => row.content === 'Selected current question').length, 1);
  assert.equal(input.messages.at(-1).content, 'Selected current question');
  assert.equal(input.messages.some(row => row.content === 'Previous generated answer'), true);
});

test('serialized JSON compaction preserves first and newest escaping-heavy evidence and ISO dates', () => {
  const at = new Date('2026-10-10T08:09:10.000Z');
  const original = { sampleMessages: 13, messages: Array.from({ length: 13 }, (_, index) => ({ at, text: `${index === 0 ? 'FIRST_EVIDENCE' : index === 12 ? 'NEWEST_EVIDENCE' : 'Middle'} ${'\\"'.repeat(125)}` })) };
  const before = JSON.stringify(original);
  const json = compactContextJson(original, { preserveFirstMessage: true });
  const parsed = JSON.parse(json);
  assert.ok(Buffer.byteLength(json) <= 6500);
  assert.ok(parsed.messages.length < 13);
  assert.equal(parsed.contextTruncated, true);
  assert.match(parsed.messages[0].text, /^FIRST_EVIDENCE/);
  assert.match(parsed.messages.at(-1).text, /^NEWEST_EVIDENCE/);
  assert.equal(parsed.messages.at(-1).at, at.toISOString());
  assert.equal(parsed.sampleMessages, parsed.messages.length);
  assert.equal(JSON.stringify(original), before);
});

test('ticket system context stays valid JSON and retains newest evidence after serialized compaction', async () => {
  const db = {
    ticket: {
      findFirst: async () => ({ id: 'ticket-a', ticketNum: 5, creatorId: 'creator', messages: Array.from({ length: 30 }, (_, index) => ({ id: `message-${index}`, authorId: 'creator', isBot: false, isInternal: false, timestamp: new Date('2026-10-10T08:09:10.000Z'), content: `${index === 0 ? 'NEWEST_EVIDENCE' : 'Earlier evidence'} ${'\\"'.repeat(150)}` })) }),
      findMany: async () => [], count: async () => 0,
    },
    message: { count: async () => 30 },
  };
  const result = await getSystemLiveContextDetails({ prompt: 'ticket #5', user: staff, db });
  const parsed = JSON.parse(result.context);
  assert.equal(result.contextType, 'TICKET_SPECIFIC');
  assert.ok(result.contextBytes <= 6500);
  assert.match(parsed.data.messages.at(-1).text, /^NEWEST_EVIDENCE/);
  assert.equal(parsed.data.messages.at(-1).at, '2026-10-10T08:09:10.000Z');
  assert.equal(parsed.data.sampledMessages, parsed.data.messages.length);
});

test('only an explicit ticket reference routes numbers into private ticket reads', async () => {
  assert.deepEqual(contextIntent('ticket #123'), { type: 'TICKET_SPECIFIC', ticketNum: 123 });
  assert.deepEqual(contextIntent('Kiểm tra #456'), { type: 'TICKET_SPECIFIC', ticketNum: 456 });
  for (const prompt of ['Tính 1200 cộng 34', 'Có 3000 người chơi', 'hello']) {
    assert.equal(contextIntent(prompt).type, 'MICRO_SYSTEM_BADGE');
    const result = await getSystemLiveContextDetails({ prompt, user: null, db: forbiddenDb });
    assert.equal(result.context, '');
    assert.equal(result.contextBytes, 0);
  }
  assert.equal(contextIntent('20 ticket gần đây').type, 'TICKETS_RECENT');
});

test('private context, diagnostics and table reads fail before querying without internal permission', async () => {
  const viewer = { role: 'VIEWER', allowedOptions: ['allowed'] };
  for (const operation of [
    () => getSystemLiveContextDetails({ prompt: 'ticket #1', user: viewer, db: forbiddenDb }),
    () => getSystemLiveContextDetails({ prompt: 'database', user: null, db: forbiddenDb }),
    () => diagnoseSingleTicket(1, { user: viewer, db: forbiddenDb }),
    () => performSystemAudit({ user: viewer, db: forbiddenDb }),
    () => getFullDatabaseOverview({ user: viewer, db: forbiddenDb }),
    () => getTableSampleData('Message', 2, { user: viewer, db: forbiddenDb }),
    () => getTableSampleData('GuildConfig', 2, { user: staff, db: forbiddenDb }),
  ]) await assert.rejects(operation(), { statusCode: 403 });
  for (const table of ['AiProviderCredential', 'Session', 'Staff', '__proto__', 'Ticket; DROP TABLE Ticket']) await assert.rejects(getTableSampleData(table, 2, { user: staff, db: forbiddenDb }), { code: 'TABLE_NOT_ALLOWED' });
});

test('recent tickets and ratings use current option scope and bounded newest ordering', async () => {
  const queries = [];
  const db = {
    ticket: { findMany: async query => { queries.push(query); return [{ ticketNum: 9, status: 'open' }]; } },
    rating: {
      aggregate: async query => { queries.push(query); return { _avg: { score: 4 }, _count: { score: 1 } }; },
      findMany: async query => { queries.push(query); return [{ score: 4, comment: 'person@example.com', ticket: { ticketNum: 9 } }]; },
    },
  };
  const tickets = await getSystemLiveContextDetails({ prompt: 'các ticket gần đây', user: staff, db });
  assert.equal(tickets.contextType, 'TICKETS_RECENT');
  assert.deepEqual(queries[0].where, scope);
  assert.equal(queries[0].take, 5);
  assert.deepEqual(queries[0].orderBy, [{ openedAt: 'desc' }, { id: 'desc' }]);
  const ratings = await getSystemLiveContextDetails({ prompt: 'feedback', user: staff, db });
  for (const query of queries.slice(1)) assert.deepEqual(query.where, { ticket: { is: scope } });
  assert.equal(queries[2].take, 5);
  assert.deepEqual(queries[2].orderBy, [{ createdAt: 'desc' }, { id: 'desc' }]);
  assert.equal(ratings.context.includes('person@example.com'), false);
});

test('ticket diagnostics request newest transcript and restrict creator history to permitted options', async () => {
  const queries = [];
  const db = {
    ticket: {
      findFirst: async query => { queries.push(query); return { id: 'ticket-a', ticketNum: 5, creatorId: 'creator', messages: [{ id: 'new', content: 'latest', timestamp: '2026-10-10', authorId: 'creator' }, { id: 'old', content: 'old', timestamp: '2026-10-09', authorId: 'creator' }] }; },
      findMany: async query => { queries.push(query); return []; },
      count: async query => { queries.push(query); return 0; },
    },
    message: { count: async query => { queries.push(query); return 99; } },
  };
  const result = await diagnoseSingleTicket(5, { user: staff, db });
  assert.deepEqual(queries[0].where, { AND: [{ ticketNum: 5 }, scope] });
  assert.equal(queries[0].select.messages.take, 30);
  assert.deepEqual(queries[0].select.messages.orderBy, [{ timestamp: 'desc' }, { id: 'desc' }]);
  assert.deepEqual(result.messages.map(row => row.id), ['old', 'new']);
  for (const query of queries.slice(1, 3)) assert.deepEqual(query.where, { AND: [{ creatorId: 'creator', id: { not: 'ticket-a' } }, scope] });
  assert.deepEqual(queries[3].where, { ticketId: 'ticket-a', ticket: { is: scope } });
  assert.equal(result.messagesCount, 99);
});

test('safe table catalog uses explicit projections, scoped counts and capped sample size', async () => {
  const queries = [];
  const db = { message: { findMany: async query => { queries.push(query); return [{ content: 'password=secret person@example.com', isInternal: true }]; }, count: async query => { queries.push(query); return 90; } } };
  const result = await getTableSampleData('Message', 999, { user: staff, db });
  for (const query of queries) assert.deepEqual(query.where, { ticket: { is: scope } });
  assert.equal(queries[0].take, 25);
  assert.equal(queries[0].select.content, true);
  assert.equal(Object.hasOwn(queries[0].select, 'authorId'), false);
  assert.equal(result.sampleRows[0].content.includes('secret'), false);
  assert.equal(result.totalRows, 90);
});

test('database overview gives real authorized counts without fabricated filesystem metrics', async () => {
  const calls = [];
  const db = Object.fromEntries([['ticket', 10], ['message', 30], ['rating', 2]].map(([model, count]) => [model, { count: async query => { calls.push({ model, query }); return count; } }]));
  const result = await getFullDatabaseOverview({ user: staff, guildId: 'guild', db });
  assert.deepEqual(result.tables, [{ name: 'Message', count: 30 }, { name: 'Ticket', count: 10 }, { name: 'Rating', count: 2 }]);
  for (const call of calls) assert.deepEqual(call.query.where, call.model === 'ticket' ? scope : { ticket: { is: scope } });
  assert.equal(result.fileMetricsAvailable, false);
  assert.equal(result.fileSizeMb, null);
  assert.equal(result.filePath, null);
  assert.equal(result.configSnapshot, null);
  assert.deepEqual(result.auditSnapshot.topActions, []);
});

test('health audit scopes every business query and concurrent tickets do not establish spam', async () => {
  const calls = [];
  const capture = (model, method, value) => async query => { calls.push({ model, method, query }); return typeof value === 'function' ? value(query) : value; };
  const db = {
    ticket: {
      count: capture('ticket', 'count', 0),
      findMany: capture('ticket', 'findMany', []),
      groupBy: capture('ticket', 'groupBy', query => query.by[0] === 'creatorId' ? [{ creatorId: 'creator', creatorName: 'Player', _count: { id: 3 } }] : []),
    },
    message: { count: capture('message', 'count', 0) },
    rating: { count: capture('rating', 'count', 0), findMany: capture('rating', 'findMany', []) },
  };
  const result = await performSystemAudit({ user: staff, db });
  assert.equal(calls.length, 13);
  for (const call of calls) assert.equal(JSON.stringify(call.query.where).includes('"optionId":{"in":["allowed"]}'), true);
  for (const call of calls.filter(row => row.method === 'findMany')) assert.ok(call.query.take <= 20);
  assert.equal(result.healthScoreKind, 'heuristic');
  assert.equal(result.multipleActiveUsers[0].openCount, 3);
  assert.equal(result.issues.find(row => row.code === 'MULTIPLE_ACTIVE_TICKETS').severity, 'INFO');
  assert.equal(result.issues.some(row => /SPAM/i.test(row.code)), false);
  assert.match(result.issues.find(row => row.code === 'MULTIPLE_ACTIVE_TICKETS').detail, /không chứng minh/);
});

test('cache separates actor, credential, ACL and source identities supplied by the caller', async () => {
  let time = 0;
  let calls = 0;
  const gate = createAssistanceGate({ now: () => time });
  const runtime = { provider: 'minimax', model: 'MiniMax-M3', guildId: 'guild', purpose: 'admin', keyFingerprint: 'key-one' };
  const base = { actor: staff, identity: aiCacheIdentity(runtime), source: 'source-one' };
  const execute = async () => ({ text: `result-${++calls}`, usage });
  const request = (value, actorKey = 'guild:staff-one') => gate({ actorKey, cacheKey: digest(value), execute });
  assert.equal((await request(base)).cacheHit, false);
  const hit = await request(base);
  assert.equal(hit.cacheHit, true);
  assert.equal(hit.usage.totalTokens, 0);
  for (const value of [{ ...base, actor: { ...staff, allowedOptions: ['other'] } }, { ...base, identity: aiCacheIdentity({ ...runtime, keyFingerprint: 'key-two' }) }, { ...base, source: 'source-two' }]) {
    time += ASSISTANCE_LIMITS.cooldownMs;
    assert.equal((await request(value)).cacheHit, false);
  }
  assert.equal((await request({ ...base, actor: { ...staff, discordId: 'staff-two' } }, 'guild:staff-two')).cacheHit, false);
  assert.equal(calls, 5);
  time += ASSISTANCE_LIMITS.cacheMs + 1;
  assert.equal((await request(base)).cacheHit, false);
});

test('identical in-flight request shares a completion and a different request is rejected', async () => {
  let release;
  let calls = 0;
  const gate = createAssistanceGate({ now: () => 0 });
  const execute = async () => { calls++; return new Promise(resolve => { release = resolve; }); };
  const first = gate({ actorKey: 'a', cacheKey: 'same', execute });
  await Promise.resolve();
  const second = gate({ actorKey: 'a', cacheKey: 'same', execute });
  await assert.rejects(gate({ actorKey: 'a', cacheKey: 'different', execute }), { statusCode: 429 });
  release({ text: 'one', usage });
  const results = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(results[0].cacheHit, false);
  assert.equal(results[1].cacheHit, true);
  assert.equal(results[1].usage.totalTokens, 0);
});

test('new requests obey cooldown, hourly cap and recover after the hour', async () => {
  let time = 0;
  let calls = 0;
  const gate = createAssistanceGate({ now: () => time });
  const request = cacheKey => gate({ actorKey: 'actor', cacheKey, execute: async () => ({ text: String(++calls) }) });
  await request('first');
  await assert.rejects(request('too-fast'), { statusCode: 429 });
  for (let index = 1; index < ASSISTANCE_LIMITS.hourlyRequests; index++) { time += 10000; await request(`request-${index}`); }
  time += 10000;
  await assert.rejects(request('over-cap'), { statusCode: 429 });
  assert.equal(calls, 30);
  time = 3600001;
  assert.equal((await request('new-hour')).cacheHit, false);
  assert.equal(calls, 31);
});

test('economical configuration disables reasoning without mutating saved settings', () => {
  const saved = { miniMaxThinkingEnabled: true, openRouterReasoningEnabled: true, miniMaxModel: 'MiniMax-M3' };
  const economical = economicalConfig(saved);
  assert.equal(economical.miniMaxThinkingEnabled, false);
  assert.equal(economical.openRouterReasoningEnabled, false);
  assert.equal(saved.miniMaxThinkingEnabled, true);
  assert.equal(economical.miniMaxModel, saved.miniMaxModel);
});

test('assistance payload explicitly disables reasoning even when provider defaults enable it', () => {
  const options = { messages: [{ role: 'user', content: 'Question' }], maxTokens: 900, disableReasoning: true };
  const minimax = buildCompletionPayload({ provider: 'minimax', model: 'MiniMax-M3', reasoningEnabled: true, maxCompletionTokens: 8192 }, options);
  assert.deepEqual(minimax.thinking, { type: 'disabled' });
  assert.equal(minimax.max_completion_tokens, 900);
  const openrouter = buildCompletionPayload({ provider: 'openrouter', model: 'configured/model', reasoningEnabled: true, reasoning: { effort: 'high' } }, options);
  assert.deepEqual(openrouter.reasoning, { enabled: false });
  assert.equal(openrouter.max_output_tokens, 900);
  const configured = buildCompletionPayload({ provider: 'openrouter', model: 'configured/model', reasoningEnabled: true, reasoning: { effort: 'high' } }, { ...options, disableReasoning: false });
  assert.deepEqual(configured.reasoning, { effort: 'high' });
});
