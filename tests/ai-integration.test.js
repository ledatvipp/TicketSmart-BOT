import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import express from 'express';
import axios from 'axios';
import { Collection, PermissionsBitField, PermissionFlagsBits as P } from 'discord.js';

const guildId = '100000000000000001';
const channelId = '100000000000000002';
const userId = '100000000000000003';
const adminId = '100000000000000004';
const viewerId = '100000000000000005';
const botId = '100000000000000006';
const otherChannelId = '100000000000000007';
const otherReviewerId = '100000000000000008';
const miniMaxKey = 'integration-only-minimax-key-000000';
const openRouterKey = 'sk-or-integration-only-key-000000';
const directory = await mkdtemp(join(tmpdir(), 'ai-integration-'));
const databasePath = join(directory, 'integration.db');

// Set every runtime credential before importing any production module. No dotenv
// or operational database is loaded; the only network server is local Express.
Object.assign(process.env, {
  DATABASE_URL: `file:${databasePath.replaceAll('\\', '/')}`,
  BOT_TOKEN: 'integration-only-bot-token', BOT_API_SECRET: 'integration-only-bot-api-secret',
  JWT_SECRET: 'integration-only-jwt-secret', WEBHOOK_ENCRYPTION_KEY: '21'.repeat(32),
  GUILD_ID: guildId, NODE_ENV: 'test', OPENROUTER_API_KEY: '', MINIMAX_API_KEY: '',
  OPENROUTER_FALLBACK_MODEL: 'off',
});

async function migrate() {
  const migrationDirectory = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationDirectory, { withFileTypes: true }))
    .filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  const sql = [];
  for (const entry of entries) {
    if (entry.name === '20261007000000_minimax_ai_moderation') {
      // Exercise additive migration against real pre-upgrade records.
      sql.push(`
        INSERT INTO GuildConfig(id,guildId,aiProvider,openRouterModel)
          VALUES('legacy-config','${guildId}','openrouter','vendor/saved-model');
        INSERT INTO KnowledgeCandidate(id,dedupeKey,guildId,question,normalizedQuestion,questionHash,updatedAt)
          VALUES('legacy-candidate','legacy-candidate','${guildId}','Old pending question','old pending question','old-hash',CURRENT_TIMESTAMP);
        INSERT INTO KnowledgeReview(id,candidateId,reviewerId,reviewerName,action,updatedAt)
          VALUES('legacy-review','legacy-candidate','${adminId}','Admin','APPROVE',CURRENT_TIMESTAMP);
        INSERT INTO SmartConversation(id,guildId,channelId,userId,expiresAt,updatedAt)
          VALUES('legacy-conversation','${guildId}','${channelId}','${userId}',32503680000000,CURRENT_TIMESTAMP);
        INSERT INTO SmartConversationMessage(id,conversationId,role,content)
          VALUES('legacy-message','legacy-conversation','user','Legacy support context');
      `);
    }
    sql.push(await readFile(new URL(`${entry.name}/migration.sql`, migrationDirectory), 'utf8'));
  }
  let sqlite;
  try { sqlite = await import('node:sqlite'); } catch { /* Node 18 fallback. */ }
  if (sqlite) {
    const connection = new sqlite.DatabaseSync(databasePath);
    try {
      connection.exec('PRAGMA foreign_keys=ON');
      for (const statement of sql) connection.exec(statement);
      assert.deepEqual(connection.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { connection.close(); }
  } else {
    const result = spawnSync(process.env.PYTHON || 'python3', ['-c',
      'import json,sqlite3,sys\np=json.load(sys.stdin)\nc=sqlite3.connect(p["path"])\nc.execute("PRAGMA foreign_keys=ON")\nfor s in p["sql"]: c.executescript(s)\nassert not list(c.execute("PRAGMA foreign_key_check"))\nc.close()'],
    { input: JSON.stringify({ path: databasePath, sql }), encoding: 'utf8' });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
  }
}

let db, server, origin, auth, provider, support, pipeline, gameService, levelService, learning, moderation, outbox;
let token, viewerToken;
const originalFetch = globalThis.fetch;
const originalAxiosAdapter = axios.defaults.adapter;
const originalAxiosTransport = axios.getAdapter(originalAxiosAdapter);
const deniedChannels = new Set();
const discordRequests = [];
function discordFixture(path) {
  discordRequests.push(path);
  if (path === `/guilds/${guildId}`) return { id: guildId, owner_id: botId };
  if (path === `/guilds/${guildId}/roles`) return [{ id: guildId, permissions: String(P.ViewChannel | P.ReadMessageHistory), position: 0 }];
  if (path.startsWith(`/guilds/${guildId}/members/`)) return { user: { id: path.split('/').at(-1), bot: false }, roles: [] };
  if (path.startsWith('/channels/') && path.split('/').length === 3) {
    const id = path.split('/').at(-1);
    return { id, guild_id: guildId, type: 0, permission_overwrites: deniedChannels.has(id) ? [{ id: guildId, type: 0, deny: String(P.ViewChannel), allow: '0' }] : [] };
  }
  throw new Error(`Unexpected Discord boundary request: ${path}`);
}
let providerResponse = () => ({ status: 200, body: { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] } });
const providerCalls = [];

async function request(path, { method = 'GET', body, access = token, bot = false } = {}) {
  const response = await originalFetch(`${origin}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(access ? { Authorization: `Bearer ${access}` } : {}), ...(bot ? { 'X-Bot-Secret': process.env.BOT_API_SECRET } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  await migrate();
  ({ prisma: db } = await import('../src/lib/db.js'));
  await db.$connect();
  auth = await import('../src/api/middleware/auth.js');
  provider = await import('../src/intelligence/aiProvider.js');
  learning = await import('../src/smartlearn/smartLearnService.js');
  moderation = await import('../src/services/moderation-service.js');
  outbox = await import('../src/services/botActionOutbox.js');
  levelService = await import('../src/services/chatLevelService.js');
  gameService = await import('../src/services/chatGameService.js');
  const app = express(); app.use(express.json());
  for (const [path, module] of [
    ['/api/config', 'config'], ['/api/intelligence', 'intelligence'], ['/api/auto-actions', 'autoActions'],
    ['/api/moderation', 'moderation'], ['/api/tickets', 'tickets'], ['/api/messages', 'messages'],
    ['/api/knowledge', 'knowledge'], ['/api/clusters', 'clusters'],
  ]) app.use(path, (await import(`../src/api/routes/${module}.js`)).default);
  app.use((await import('../src/api/middleware/security.js')).apiErrorHandler);
  server = await new Promise(resolve => { const started = app.listen(0, '127.0.0.1', () => resolve(started)); });
  origin = `http://127.0.0.1:${server.address().port}`;
  process.env.API_URL = origin;
  axios.defaults.adapter = async config => {
    if (new URL(config.url, config.baseURL || origin).origin === origin) return originalAxiosTransport(config);
    assert.ok(String(config.url).startsWith('https://discord.com/api/v10/'), 'Unexpected external Axios network request');
    return { data: discordFixture(String(config.url).slice('https://discord.com/api/v10'.length)), status: 200, statusText: 'OK', headers: {}, config };
  };
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://discord.com/api/v10/')) return new Response(JSON.stringify(discordFixture(String(url).slice('https://discord.com/api/v10'.length))), { status: 200 });
    assert.equal(String(url), 'https://api.minimax.io/v1/chat/completions', 'Unexpected external network request');
    providerCalls.push(JSON.parse(options.body));
    const response = providerResponse(options);
    return new Response(JSON.stringify(response.body), { status: response.status, headers: { 'Content-Type': 'application/json' } });
  };
  pipeline = await import('../src/bot/events/messageCreate.js');
  support = await import('../src/bot/handlers/ai-support-handler.js');
});

beforeEach(async () => {
  providerCalls.length = 0;
  deniedChannels.clear(); discordRequests.length = 0;
  providerResponse = () => ({ status: 200, body: { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] } });
  await db.aiProviderCredential.deleteMany();
  await db.guildConfig.update({ where: { guildId }, data: { aiProvider: 'openrouter', aiChatConfig: '{}', conversationLearningConfig: '{}', moderationConfig: '{}', smartSupportEnabled: false, smartSupportChannelIds: '', smartLearnEnabled: false, smartLearnAdminVotesRequired: 1, smartLearnStaffVotesRequired: 2 } });
  await db.staff.upsert({ where: { discordId: adminId }, create: { discordId: adminId, username: 'Admin', role: 'ADMIN' }, update: { role: 'ADMIN', permissions: '{}' } });
  await db.staff.upsert({ where: { discordId: viewerId }, create: { discordId: viewerId, username: 'Viewer', role: 'VIEWER' }, update: { role: 'VIEWER', permissions: '{}' } });
  token = auth.generateAccessToken({ discordId: adminId });
  viewerToken = auth.generateAccessToken({ discordId: viewerId });
  provider.clearAiProviderCredentialCache();
});

after(async () => {
  await support?.stopAiSupportRuntime();
  globalThis.fetch = originalFetch;
  axios.defaults.adapter = originalAxiosAdapter;
  if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await db?.$disconnect();
  await rm(directory, { recursive: true, force: true });
});

test('additive migration preserves legacy provider, pending candidates, votes and support history', async () => {
  const config = (await request('/api/config')).body.data;
  assert.equal(config.aiProvider, 'openrouter'); assert.equal(config.openRouterModel, 'vendor/saved-model');
  assert.equal(config.miniMaxThinkingEnabled, false);
  for (const field of ['aiChatConfig', 'conversationLearningConfig', 'moderationConfig']) {
    assert.equal(config[field].enabled, false); assert.deepEqual(config[field].channelIds, []);
  }
  assert.equal((await db.knowledgeCandidate.findUnique({ where: { id: 'legacy-candidate' } })).status, 'PENDING');
  const vote = await db.knowledgeReview.findUnique({ where: { id: 'legacy-review' } });
  assert.equal(vote.candidateFingerprint, ''); assert.equal(vote.publicationConfirmed, false);
  const conversation = await request(`/api/intelligence/conversations/context?guildId=${guildId}&channelId=${channelId}&userId=${userId}`, { bot: true });
  assert.equal(conversation.body.data.purpose, 'support');
  assert.equal(conversation.body.data.messages[0].content, 'Legacy support context');
  assert.equal((await request(`/api/intelligence/conversations/context?guildId=${guildId}&channelId=${channelId}&userId=${userId}&purpose=chat`, { bot: true })).body.data, null);
});

test('credential routes use current staff RBAC and reject deleted or demoted staff tokens', async () => {
  const endpoint = '/api/config/ai-provider/minimax/key';
  assert.equal((await request(endpoint, { method: 'PUT', body: { apiKey: miniMaxKey }, access: null })).status, 401);
  assert.equal((await request(endpoint, { method: 'PUT', body: { apiKey: miniMaxKey }, access: viewerToken })).status, 403);
  await db.staff.update({ where: { discordId: adminId }, data: { role: 'VIEWER' } });
  assert.equal((await request(endpoint, { method: 'PUT', body: { apiKey: miniMaxKey } })).status, 403);
  await db.staff.delete({ where: { discordId: adminId } });
  assert.equal((await request('/api/config/ai-provider')).status, 401);
  assert.equal(await db.aiProviderCredential.count(), 0);
});

test('real credential upsert encrypts keys, status omits plaintext and legacy OpenRouter routes remain isolated', async () => {
  assert.equal((await request('/api/config/ai-provider/key', { method: 'PUT', body: { apiKey: openRouterKey } })).status, 200);
  assert.equal((await request('/api/config/ai-provider/minimax/key', { method: 'PUT', body: { apiKey: miniMaxKey } })).status, 200);
  const secrets = await import('../src/lib/secrets.js');
  const credentials = await db.aiProviderCredential.findMany();
  assert.equal(credentials.length, 2);
  for (const row of credentials) {
    assert.ok(row.apiKeyCiphertext.startsWith('enc:v1:'));
    assert.equal(secrets.decryptSecret(row.apiKeyCiphertext), row.provider === 'minimax' ? miniMaxKey : openRouterKey);
  }
  const rotated = `${miniMaxKey}-rotated`;
  assert.equal((await request('/api/config/ai-provider/minimax/key', { method: 'PUT', body: { apiKey: rotated } })).status, 200);
  assert.equal(await db.aiProviderCredential.count(), 2);
  const runtime = await provider.resolveAiProviderRuntime({ guildId, aiProvider: 'minimax' });
  assert.equal(runtime.headers.Authorization, `Bearer ${rotated}`);
  const status = await request('/api/config/ai-provider');
  for (const key of [miniMaxKey, rotated, openRouterKey]) assert.equal(JSON.stringify(status.body).includes(key), false);
  for (const log of await db.auditLog.findMany({ where: { action: { startsWith: 'config.ai.' } } })) {
    assert.equal(log.metadata.includes(rotated), false); assert.equal(log.metadata.includes(openRouterKey), false);
  }
  assert.equal((await request('/api/config/ai-provider/minimax/key', { method: 'DELETE' })).status, 200);
  assert.equal(await provider.resolveAiProviderRuntime({ guildId, aiProvider: 'minimax' }), null);
  assert.ok(await db.aiProviderCredential.findUnique({ where: { guildId_provider: { guildId, provider: 'openrouter' } } }));
  assert.equal((await request('/api/config/ai-provider/key', { method: 'DELETE' })).status, 200);
  assert.equal(await db.aiProviderCredential.count(), 0);
});

test('provider connection test persists real OK status and rejects unsupported response without echoing it', async () => {
  await request('/api/config/ai-provider/minimax/key', { method: 'PUT', body: { apiKey: miniMaxKey } });
  const ok = await request('/api/config/ai-provider/minimax/test', { method: 'POST', body: {} });
  assert.equal(ok.status, 200); assert.equal(ok.body.data.response, 'OK');
  assert.equal((await db.aiProviderCredential.findUnique({ where: { guildId_provider: { guildId, provider: 'minimax' } } })).lastTestStatus, 'ok');
  providerResponse = () => ({ status: 200, body: { choices: [{ message: { content: 'unexpected-sensitive-provider-response' }, finish_reason: 'stop' }] } });
  const failed = await request('/api/config/ai-provider/minimax/test', { method: 'POST', body: {} });
  assert.equal(failed.status, 502); assert.equal(JSON.stringify(failed.body).includes('unexpected-sensitive-provider-response'), false);
  assert.equal((await db.aiProviderCredential.findUnique({ where: { guildId_provider: { guildId, provider: 'minimax' } } })).lastTestStatus, 'error');
});

test('AI usage persists successes, invalid JSON and provider rejection without storing request content', async () => {
  const { requestAiCompletion } = await import('../src/intelligence/ai-completion.js');
  const purpose = 'integration_usage';
  const config = { guildId, aiAdminOnly: false, aiProvider: 'minimax' };
  const requestCompletion = () => requestAiCompletion({ config, purpose, overrideApiKey: miniMaxKey, retries: 0,
    messages: [{ role: 'user', content: 'private-request-content-must-not-be-counted' }],
    schema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } },
  });
  providerResponse = () => ({ status: 200, body: { choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 2, completion_tokens_details: { reasoning_tokens: 1 } } } });
  await requestCompletion();
  providerResponse = () => ({ status: 200, body: { choices: [{ message: { content: 'private-invalid-output-never-store' }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 3, completion_tokens_details: { reasoning_tokens: 1 } } } });
  await assert.rejects(requestCompletion(), error => error.code === 'INVALID_JSON');
  providerResponse = () => ({ status: 401, body: { error: { message: 'private-provider-error-never-store' } } });
  await assert.rejects(requestCompletion(), error => error.status === 401);
  await db.$disconnect(); await db.$connect();
  const counter = await db.aiUsageCounter.findUnique({ where: { guildId_provider_model_purpose: { guildId, provider: 'minimax', model: 'MiniMax-M3', purpose } } });
  assert.equal(counter.requests, 3); assert.equal(counter.failures, 2);
  assert.equal(counter.inputTokens, 18); assert.equal(counter.outputTokens, 5); assert.equal(counter.reasoningTokens, 2); assert.equal(counter.lastError, 'HTTP_401');
  const response = await request('/api/config/ai-provider');
  assert.equal(response.status, 200);
  const snapshot = response.body.data.tokenUsage.find(item => item.purpose === purpose);
  assert.equal(snapshot.requests, 3); assert.equal(snapshot.totalTokens, 23);
  for (const text of ['private-request-content', 'private-invalid-output', 'private-provider-error']) assert.equal(JSON.stringify(snapshot).includes(text), false);
});

test('configuration and explicit provider routes reject invalid provider/model/thinking/JSON with safe 400s', async () => {
  for (const body of [
    { aiProvider: 'untrusted' }, { miniMaxModel: 'bad\nmodel' }, { miniMaxThinkingEnabled: 'true' },
    { miniMaxMaxCompletionTokens: 1 }, { aiChatConfig: '{invalid' }, { moderationConfig: '[]' },
    { conversationLearningConfig: null },
  ]) {
    const response = await request('/api/config', { method: 'PUT', body });
    assert.equal(response.status, 400, JSON.stringify(body)); assert.equal(response.body.success, false);
  }
  assert.equal((await request('/api/config/ai-provider/untrusted/key', { method: 'PUT', body: { apiKey: miniMaxKey } })).status, 400);
  assert.equal((await request('/api/config/ai-provider/minimax/test', { method: 'POST', body: { model: 'bad model' } })).status, 400);
  assert.equal((await request('/api/config/ai-provider/minimax/key', { method: 'PUT', body: { apiKey: 'tiny' } })).status, 400);
  assert.equal((await db.guildConfig.findUnique({ where: { guildId } })).openRouterModel, 'vendor/saved-model');
  const response = await request('/api/config', { method: 'PUT', body: { aiProvider: 'minimax', aiChatConfig: { enabled: true, channelIds: [channelId, 'bad', channelId], maxAnswerChars: 9000 } } });
  assert.equal(response.status, 200);
  const config = (await request('/api/config')).body.data;
  assert.equal(config.aiProvider, 'minimax'); assert.equal(config.openRouterModel, 'vendor/saved-model');
  assert.deepEqual(config.aiChatConfig.channelIds, [channelId]); assert.equal(config.aiChatConfig.maxAnswerChars, 1800);
});

test('support/chat purposes and actual thread channels persist independently through database reconnect', async () => {
  const save = (purpose, channel, content) => request('/api/intelligence/conversations/context', { method: 'POST', bot: true, body: { guildId, channelId: channel, userId, purpose, messages: [{ role: 'user', content }], maxMessages: 2 } });
  await save('chat', channelId, 'Chat-only history'); await save('support', otherChannelId, 'Thread-only support history');
  await db.$disconnect(); await db.$connect();
  const read = async (purpose, channel) => (await request(`/api/intelligence/conversations/context?guildId=${guildId}&channelId=${channel}&userId=${userId}&purpose=${purpose}`, { bot: true })).body.data;
  assert.equal((await read('chat', channelId)).messages[0].content, 'Chat-only history');
  assert.equal((await read('support', channelId)).messages[0].content, 'Legacy support context');
  assert.equal((await read('support', otherChannelId)).messages[0].content, 'Thread-only support history');
  assert.equal(await read('chat', otherChannelId), null);
  await request('/api/intelligence/conversations/context', { method: 'DELETE', bot: true, body: { guildId, channelId, userId, purpose: 'chat' } });
  assert.equal(await read('chat', channelId), null); assert.ok(await read('support', channelId));
  await db.smartConversation.updateMany({ where: { guildId, channelId: otherChannelId }, data: { expiresAt: new Date(0) } });
  assert.equal(await read('support', otherChannelId), null);
});

async function candidate(question, overrides = {}) {
  await db.guildConfig.update({ where: { guildId }, data: { smartLearnEnabled: true } });
  const result = await learning.createOrMergeCandidate(db, {
    guildId, question, proposedTitle: question, proposedAnswer: 'Bạn dùng /spawn để trở về điểm xuất phát. Đây là câu trả lời staff đã xác minh đầy đủ.',
    sourceType: 'PUBLIC_CONVERSATION', sourceChannelId: channelId, sourceMessageId: '100000000000000010', sourceUserId: userId,
    sourceExamples: [{ question, answer: 'Bạn dùng /spawn.', sourceChannelId: channelId, sourceUserId: userId, visibility: 'PUBLIC' }],
    config: {}, ...overrides,
  });
  assert.ok(result.candidate, JSON.stringify(result));
  return result.candidate;
}
const allowReviewer = async () => ({ allowed: true, isAdmin: true });
const vote = { reviewerId: adminId, reviewerName: 'Admin', action: 'APPROVE', reason: 'Đã kiểm tra' };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('pending private candidates and source provenance survive reconnect without automatic publication', async () => {
  const pending = await candidate('Private reconnect example?', { sourceType: 'TICKET_RESOLUTION', sourceTicketId: 'private-ticket', sourceExamples: [{ question: 'private reconnect example?', sourceChannelId: otherChannelId, visibility: 'PRIVATE', requiresPublicationConfirmation: true }] });
  await db.$disconnect(); await db.$connect();
  const stored = await db.knowledgeCandidate.findUnique({ where: { id: pending.id }, include: { reviews: true } });
  assert.ok(['PENDING', 'NEEDS_ADMIN'].includes(stored.status)); assert.equal(stored.approvedArticleId, null);
  assert.equal(JSON.parse(stored.sourceExamples)[0].visibility, 'PRIVATE'); assert.equal(stored.reviews.length, 0);
});

test('private candidate publication requires explicit confirmation and fresh native source access', async () => {
  await db.guildConfig.update({ where: { guildId }, data: { smartLearnAdminVotesRequired: 1 } });
  const row = await candidate('A verified private source procedure?', { proposedTitle: 'Verified public procedure', sourceType: 'TICKET_RESOLUTION', sourceTicketId: 'private-review-source' });
  let result = await learning.reviewCandidate(db, row.id, vote);
  assert.equal(result.published, false);
  assert.equal((await db.knowledgeCandidate.findUnique({ where: { id: row.id } })).approvedArticleId, null);
  deniedChannels.add(channelId);
  await assert.rejects(learning.reviewCandidate(db, row.id, { ...vote, publicationConfirmed: true }), /quyền đọc|nguồn/);
  deniedChannels.delete(channelId);
  result = await learning.reviewCandidate(db, row.id, { ...vote, publicationConfirmed: true });
  assert.equal(result.published, true);
  const aliases = await db.knowledgeAlias.findMany({ where: { articleId: result.article.id } });
  assert.ok(aliases.every(alias => alias.phrase === row.proposedTitle));
  assert.equal(aliases.some(alias => alias.phrase === row.question), false);
});

test('blank legacy vote fingerprints cannot authorize publication of a newly reviewed candidate', async () => {
  await db.guildConfig.update({ where: { guildId }, data: { smartLearnAdminVotesRequired: 2, smartLearnStaffVotesRequired: 10 } });
  const row = await candidate('A procedure with an old unbound approval?');
  await db.knowledgeReview.create({ data: { candidateId: row.id, reviewerId: otherReviewerId, reviewerName: 'Previous admin', reviewerKind: 'ADMIN', action: 'APPROVE' } });
  const result = await learning.reviewCandidate(db, row.id, vote);
  assert.equal(result.published, false);
  assert.equal((await db.knowledgeCandidate.findUnique({ where: { id: row.id } })).approvalCount, 1);
});

test('a source merge while authorization is pending rejects stale approval before writing a vote', async () => {
  const row = await candidate('How to reconnect after lag?');
  const entered = deferred(); const resume = deferred();
  const review = learning.reviewCandidate(db, row.id, vote, { access: async () => { entered.resolve(); await resume.promise; return allowReviewer(); } });
  const rejected = assert.rejects(review, error => error.code === 'CANDIDATE_CHANGED');
  await entered.promise;
  await candidate('How to reconnect after lag?', { sourceType: 'TICKET_RESOLUTION', sourceExamples: [{ question: row.question, sourceChannelId: otherChannelId, visibility: 'PRIVATE', requiresPublicationConfirmation: true }] });
  resume.resolve(); await rejected;
  assert.equal(await db.knowledgeReview.count({ where: { candidateId: row.id } }), 0);
  assert.equal((await db.knowledgeCandidate.findUnique({ where: { id: row.id } })).approvedArticleId, null);
});

test('replacement answer invalidates earlier votes and stale reviewers cannot overwrite the new answer', async () => {
  await db.guildConfig.update({ where: { guildId }, data: { smartLearnAdminVotesRequired: 2, smartLearnStaffVotesRequired: 10 } });
  const row = await candidate('How to find a lost inventory?');
  await learning.reviewCandidate(db, row.id, vote, { access: allowReviewer });
  const entered = deferred(); const resume = deferred();
  const stale = learning.reviewCandidate(db, row.id, { ...vote, reviewerId: viewerId }, { access: async () => { entered.resolve(); await resume.promise; return allowReviewer(); } });
  const rejected = assert.rejects(stale, error => error.code === 'CANDIDATE_CHANGED');
  await entered.promise;
  const answer = 'Bạn cần liên hệ staff để kiểm tra lịch sử kho đồ và xác minh dữ liệu trước khi xử lý.';
  await learning.reviewCandidate(db, row.id, { ...vote, reviewerId: otherReviewerId, action: 'ALTERNATIVE', answer }, { access: allowReviewer });
  resume.resolve(); await rejected;
  const updated = await db.knowledgeCandidate.findUnique({ where: { id: row.id }, include: { reviews: true } });
  assert.equal(updated.proposedAnswer, answer); assert.equal(updated.reviews.length, 1);
  assert.equal(updated.reviews[0].reviewerId, otherReviewerId);
  assert.equal(updated.reviews[0].candidateFingerprint, learning.candidateReviewFingerprint(updated));
  assert.equal(updated.approvedArticleId, null);
});

test('source changes after voting prevent publication even when current reviewer access is rechecked', async () => {
  await db.guildConfig.update({ where: { guildId }, data: { smartLearnAdminVotesRequired: 1 } });
  const row = await candidate('How to return to lobby?');
  let calls = 0; const entered = deferred(); const resume = deferred();
  const review = learning.reviewCandidate(db, row.id, vote, { access: async () => { if (++calls === 2) { entered.resolve(); await resume.promise; } return allowReviewer(); } });
  await entered.promise;
  await candidate('How to return to lobby?', { sourceType: 'TICKET_RESOLUTION', sourceExamples: [{ question: row.question, sourceChannelId: otherChannelId, visibility: 'PRIVATE', requiresPublicationConfirmation: true }] });
  resume.resolve();
  const result = await review;
  assert.equal(result.published, false); assert.equal(result.unchanged, true);
  const updated = await db.knowledgeCandidate.findUnique({ where: { id: row.id }, include: { reviews: true } });
  assert.equal(updated.approvedArticleId, null);
  assert.notEqual(updated.reviews[0].candidateFingerprint, learning.candidateReviewFingerprint(updated));
});

test('real ticket worker routes lease and acknowledge only historical ticket kinds after reconnect', async () => {
  await db.botActionDelivery.deleteMany(); await db.moderationCase.deleteMany();
  const config = (await import('../src/moderation/config.js')).normalizeModerationConfig({ enabled: true, channelIds: [channelId] });
  const messageIds = Array.from({ length: 5 }, (_, i) => String(100000000000000020n + BigInt(i)));
  const row = await moderation.persistAutomaticCase({ guildId, channelId, userId, messageId: messageIds.at(-1), decision: { confirmed: true, category: 'spam', confidence: 0.99, messageIds, reason: 'Spam' }, evidence: messageIds.map(messageId => ({ messageId, channelId, content: 'repeated', contentHash: 'hash', at: Date.now() })), config }, db);
  await outbox.enqueueBotAction(db, { dedupeKey: 'integration-ticket', kind: 'sla-breach', channelId, payload: { ticketId: 'test-ticket' } });
  await db.$disconnect(); await db.$connect();
  assert.equal((await db.moderationCase.findUnique({ where: { id: row.id } })).status, 'CONFIRMED');
  const ticket = await request('/api/auto-actions/run', { method: 'POST', bot: true, body: {} });
  assert.equal(ticket.status, 200); assert.deepEqual(ticket.body.data.actions.map(action => action.kind), ['sla-breach']);
  const mod = await request('/api/moderation/run', { method: 'POST', bot: true, body: {} });
  assert.equal(mod.status, 200); assert.ok(mod.body.data.actions.every(action => action.kind.startsWith('moderation-')));
  const reminder = mod.body.data.actions.find(action => action.kind === 'moderation-remind');
  assert.ok(reminder);
  assert.equal((await request(`/api/auto-actions/${reminder.deliveryId}/ack`, { method: 'POST', bot: true, body: { success: true, attempt: reminder.attempt } })).status, 404);
  assert.equal((await request(`/api/moderation/deliveries/${reminder.deliveryId}/ack`, { method: 'POST', bot: true, body: { success: true, delivered: true, attempt: reminder.attempt } })).status, 200);
  assert.ok((await db.moderationCase.findUnique({ where: { id: row.id } })).reminderDeliveredAt);
  const action = ticket.body.data.actions[0];
  assert.equal((await request(`/api/auto-actions/${action.deliveryId}/ack`, { method: 'POST', bot: true, body: { success: true, attempt: action.attempt } })).status, 200);
});

test('warning completion and notification outbox are atomic and failed notification preserves the warning', async () => {
  await db.botActionDelivery.deleteMany();
  const row = await db.moderationCase.create({ data: { dedupeKey: 'integration-manual-warning', guildId, channelId, userId, origin: 'MANUAL', category: 'warn', status: 'PENDING', reason: 'Staff warning' } });
  await outbox.enqueueBotAction(db, { dedupeKey: `moderation-manual:${row.id}:manual`, kind: 'moderation-manual', channelId, payload: { caseId: row.id, guildId, userId, actorId: adminId, action: 'warn' } });
  const actions = (await request('/api/moderation/run', { method: 'POST', bot: true, body: {} })).body.data.actions;
  const action = actions.find(item => item.kind === 'moderation-manual');
  const complete = { method: 'POST', bot: true, body: { success: true, outcome: 'completed', attempt: action.attempt } };
  const endpoint = `/api/moderation/deliveries/${action.deliveryId}/ack`;
  assert.equal((await request(endpoint, complete)).status, 200);
  assert.equal((await db.moderationCase.findUnique({ where: { id: row.id } })).status, 'COMPLETED');
  assert.equal((await request(endpoint, complete)).status, 200);
  assert.equal(await db.botActionDelivery.count({ where: { kind: 'moderation-warn-notice', dedupeKey: { contains: row.id } } }), 1);
  await db.$disconnect(); await db.$connect();
  const notice = (await request('/api/moderation/run', { method: 'POST', bot: true, body: {} })).body.data.actions.find(item => item.kind === 'moderation-warn-notice');
  assert.ok(notice); assert.equal(notice.caseId, row.id);
  await db.botActionDelivery.update({ where: { id: notice.deliveryId }, data: { attempts: 6 } });
  const failed = await request(`/api/moderation/deliveries/${notice.deliveryId}/ack`, { method: 'POST', bot: true, body: { success: false, error: 'Cannot DM member', attempt: 6 } });
  assert.equal(failed.status, 200); assert.equal(failed.body.data.status, 'dead');
  assert.equal((await db.moderationCase.findUnique({ where: { id: row.id } })).status, 'COMPLETED');
  assert.ok((await request(`/api/moderation/warnings/bot?userId=${userId}`, { bot: true })).body.data.some(item => item.id === row.id));
});

test('case list/detail protect every evidence source and recheck current Discord access per request', async () => {
  const row = await db.moderationCase.create({ data: { dedupeKey: 'integration-merged-source-case', guildId, channelId, userId: otherReviewerId, category: 'spam', evidence: JSON.stringify([{ channelId, content: 'visible' }, { channelId: otherChannelId, content: 'private evidence' }]) } });
  await db.guildConfig.update({ where: { guildId }, data: { moderationConfig: JSON.stringify({ enabled: true, channelIds: [channelId, otherChannelId] }) } });
  assert.equal((await request(`/api/moderation/cases/${row.id}`)).status, 200);
  assert.ok(discordRequests.includes(`/channels/${otherChannelId}`));
  deniedChannels.add(otherChannelId);
  assert.equal((await request(`/api/moderation/cases/${row.id}`)).status, 404);
  const list = await request(`/api/moderation/cases?userId=${otherReviewerId}`);
  assert.equal(list.status, 200); assert.equal(list.body.data.items.some(item => item.id === row.id), false);
  deniedChannels.delete(otherChannelId);
  assert.equal((await request(`/api/moderation/cases/${row.id}`)).status, 200);
});

test('thirty-day evidence redaction preserves merged source ACL until ninety-day case expiry', async () => {
  const now = Date.now(); const createdAt = new Date(now - 31 * 86400_000);
  const evidence = [{ channelId, messageId: '100000000000000030', at: createdAt.getTime(), content: 'old source text', contentHash: 'old-hash' },
    { channelId: otherChannelId, messageId: '100000000000000031', at: createdAt.getTime(), content: 'old private source text', contentHash: 'private-hash' }];
  const row = await db.moderationCase.create({ data: { dedupeKey: 'integration-retained-source-case', guildId, channelId, userId: otherReviewerId, category: 'spam', reason: 'old source reason', evidence: JSON.stringify(evidence), createdAt } });
  await moderation.cleanupModeration(db, now);
  const stored = await db.moderationCase.findUnique({ where: { id: row.id } });
  assert.equal(stored.reason, '');
  assert.deepEqual(JSON.parse(stored.evidence), evidence.map(({ channelId: sourceChannel, messageId, at }) => ({ channelId: sourceChannel, messageId, at })));
  assert.equal(JSON.stringify(stored).includes('old private source text'), false);
  assert.equal((await request(`/api/moderation/cases/${row.id}`)).status, 200);
  deniedChannels.add(otherChannelId);
  assert.equal((await request(`/api/moderation/cases/${row.id}`)).status, 404);
  await moderation.cleanupModeration(db, now + 60 * 86400_000);
  assert.equal(await db.moderationCase.findUnique({ where: { id: row.id } }), null);
});

test('intelligence dashboard conversation listing excludes revoked source access', async () => {
  await request('/api/intelligence/conversations/context', { method: 'POST', bot: true, body: { guildId, channelId: otherChannelId, userId, purpose: 'chat', context: { private: 'source-scoped context' }, messages: [{ role: 'user', content: 'Private source context' }] } });
  let list = await request('/api/intelligence/conversations');
  assert.equal(list.status, 200); assert.ok(list.body.data.items.some(item => item.channelId === otherChannelId));
  deniedChannels.add(otherChannelId);
  list = await request('/api/intelligence/conversations');
  assert.equal(list.status, 200); assert.equal(list.body.data.items.some(item => item.channelId === otherChannelId), false);
  assert.equal(JSON.stringify(list.body).includes('source-scoped context'), false);
});

function message(id, content, name = 'chat-chung') {
  const guild = { id: guildId, roles: { everyone: {}, fetch: async () => {} }, members: { me: {} }, channels: { cache: new Collection() } };
  const member = { id: userId, guild, user: { bot: false }, roles: { cache: new Collection() }, permissions: new PermissionsBitField(0n) };
  const source = { id, guildId, guild, channelId, member, content, author: { id: userId, username: 'Player', bot: false },
    channel: { id: channelId, name, permissionsFor: () => ({ has: () => true }), isThread: () => false },
    client: { user: { id: botId } }, mentions: { has: () => true }, attachments: new Collection(), embeds: [], createdAt: new Date(), createdTimestamp: Date.now(),
  };
  guild.channels.fetch = async () => source.channel;
  return source;
}

test('provider rejection in queued public chat does not suppress actual ChatGames award or normal XP', { timeout: 15000 }, async () => {
  await request('/api/config/ai-provider/minimax/key', { method: 'PUT', body: { apiKey: miniMaxKey } });
  const levelConfig = levelService.normalizeChatLevelConfig({ enabled: true, requiredVerifiedRoleIds: [], announcementEnabled: false, allowedChannelIds: [channelId], minContentLength: 1,
    chatGames: { enabled: true, channelId, requireVerifiedRole: false, categories: ['arithmetic'] } });
  const cfg = { aiAdminOnly: false, aiProvider: 'minimax', aiChatConfig: { enabled: true, channelIds: [channelId], cooldownSeconds: 5 }, chatLevelConfig: levelConfig, ticketAiEnabled: false };
  await request('/api/config', { method: 'PUT', body: cfg });
  (await import('../src/bot/utils/api.js')).clearConfigCache();
  providerResponse = () => ({ status: 401, body: { error: { message: 'integration-only-provider-rejection' } } });
  await db.chatGameChannelState.create({ data: { guildId, channelId, nextQuestionAt: new Date(0) } });
  const pending = await gameService.createDueChatGameRound({ guildId, channelId, config: levelConfig, random: () => 0 });
  assert.equal(pending.created, true);
  await gameService.openChatGameRound({ roundId: pending.round.id, questionMessageId: '100000000000000039', config: levelConfig });
  const reply = deferred();
  const gameMessage = message('100000000000000040', JSON.parse(pending.round.answerSpec).answers[0]);
  gameMessage.reply = async body => { assert.match(body.content, /thử lại sau/); reply.resolve(); };
  await pipeline.execute(gameMessage); await reply.promise;
  assert.equal((await db.chatGameRound.findUnique({ where: { id: pending.round.id } })).status, 'WON');
  const beforeXp = (await db.chatLevelProfile.findUnique({ where: { guildId_userId: { guildId, userId } } })).totalExperience;
  const normalMessage = message('100000000000000041', 'Một câu trò chuyện khác hẳn để nhận điểm kinh nghiệm.');
  normalMessage.author = { ...normalMessage.author, id: viewerId }; normalMessage.member.id = viewerId;
  normalMessage.reply = async () => {};
  await pipeline.execute(normalMessage);
  const profile = await db.chatLevelProfile.findUnique({ where: { guildId_userId: { guildId, userId: viewerId } } });
  assert.equal(profile.totalExperience, levelConfig.xpPerMessage);
  assert.ok(beforeXp >= pending.round.bonusExperience); assert.ok(providerCalls.length >= 1);
});

test('provider rejection during ticket assistance preserves real ticket message logging', async () => {
  await request('/api/config/ai-provider/minimax/key', { method: 'PUT', body: { apiKey: miniMaxKey } });
  const ticket = await db.ticket.create({ data: { ticketNum: 9901, type: 'support', creatorId: userId, creatorName: 'Player', channelId, status: 'open' } });
  await request('/api/config', { method: 'PUT', body: { aiAdminOnly: false, aiProvider: 'minimax', aiChatConfig: {}, ticketAiEnabled: true, ticketRequireCluster: false, smartKnowledgeEnabled: false, smartAiEnabled: true, ticketAiTriageEnabled: true, chatLevelConfig: {} } });
  (await import('../src/bot/utils/api.js')).clearConfigCache();
  providerResponse = () => ({ status: 401, body: { error: { message: 'integration-only-provider-rejection' } } });
  const source = message('100000000000000050', 'Tôi cần giúp về một vấn đề khác trên máy chủ?', 'ticket-9901');
  source.channel.guildId = guildId;
  source.channel.client = source.client;
  source.channel.messages = { fetchPinned: async () => new Collection() };
  source.channel.sendTyping = async () => {};
  source.channel.send = async body => { assert.deepEqual(body.allowedMentions.parse, []); return { id: '100000000000000051', pin: async () => {} }; };
  await pipeline.execute(source);
  const stored = await db.message.findUnique({ where: { discordMessageId: source.id } });
  assert.equal(stored.ticketId, ticket.id); assert.equal(stored.content, source.content);
  assert.equal((await db.ticket.findUnique({ where: { id: ticket.id } })).messageCount, 1);
  assert.ok(providerCalls.length >= 1);
});
