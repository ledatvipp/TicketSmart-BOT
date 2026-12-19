import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { isAdminAiOnly, assertCompletionPolicy } from '../src/intelligence/ai-policy.js';
import { requestAiCompletion } from '../src/intelligence/ai-completion.js';
import { createEmbedding } from '../src/intelligence/embeddingClient.js';
import { searchKnowledgeForBot } from '../src/api/controllers/knowledgeController.js';
import { prisma } from '../src/lib/db.js';

const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; });
const playerPurposes = ['answer', 'classifier', 'triage', 'chat', 'support', 'learning', 'moderation', 'ticket-answer', 'ticket-triage'];

test('missing, true and malformed admin-only values fail closed; only explicit false enables legacy AI', () => {
  for (const config of [{}, { aiAdminOnly: true }, { aiAdminOnly: null }, { aiAdminOnly: 'false' }, { aiAdminOnly: 0 }]) {
    assert.equal(isAdminAiOnly(config), true);
    for (const purpose of playerPurposes) assert.throws(() => assertCompletionPolicy(config, purpose), { code: 'AI_ADMIN_ONLY' });
  }
  assert.equal(isAdminAiOnly({ aiAdminOnly: false }), false);
  for (const purpose of playerPurposes) assert.doesNotThrow(() => assertCompletionPolicy({ aiAdminOnly: false }, purpose));
});

test('player completion calls reject before credential lookup or any model fetch', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('Unexpected model call'); };
  for (const config of [{}, { aiAdminOnly: true }]) {
    for (const purpose of playerPurposes) {
      await assert.rejects(requestAiCompletion({ config, purpose, messages: [{ role: 'user', content: 'Nội dung người chơi' }] }), { code: 'AI_ADMIN_ONLY' });
    }
  }
  await assert.rejects(requestAiCompletion({ messages: [{ role: 'user', content: 'Default answer purpose' }] }), { code: 'AI_ADMIN_ONLY' });
  assert.equal(calls, 0);
});

test('embeddings return null without fetch even when player text and provider are configured', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('Unexpected embedding call'); };
  for (const policy of [{}, { aiAdminOnly: true }, { aiAdminOnly: 'false' }]) {
    assert.equal(await createEmbedding('Player question with private details', { config: { aiProvider: 'openrouter', openRouterEmbeddingModel: 'openai/text-embedding-3-small', ...policy }, cache: true }), null);
  }
  assert.equal(await createEmbedding('Default embedding policy'), null);
  assert.equal(calls, 0);
});

test('bot knowledge API preserves a lower ranked competing source when threshold zero is explicit', async () => {
  const originalConfig = prisma.guildConfig.findUnique;
  const originalArticles = prisma.knowledgeArticle.findMany;
  const originalUpdate = prisma.knowledgeArticle.updateMany;
  const now = new Date();
  const base = { title: 'Quasar', keywords: 'quasar', content: 'Reviewed source', enabled: true, status: 'PUBLISHED', visibility: 'PUBLIC', confidenceFloor: 0.05, updatedAt: now, clusterKeys: '*' };
  const articles = [
    { ...base, id: 'faq-one', category: 'payments', qualityScore: (0.90 - 0.72) / 0.28 },
    { ...base, id: 'faq-two', category: 'inventory', qualityScore: (0.80 - 0.72) / 0.28 },
  ];
  let modelCalls = 0;
  const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  try {
    globalThis.fetch = async () => { modelCalls++; throw new Error('Unexpected FAQ model call'); };
    prisma.guildConfig.findUnique = async () => ({ aiAdminOnly: true, smartKnowledgeThreshold: 0.85, smartEvidenceMinScore: 0.80, smartEvidenceMinTopGap: 0.15 });
    prisma.knowledgeArticle.findMany = async query => {
      assert.equal(query.where.status, 'PUBLISHED'); assert.equal(query.where.visibility, 'PUBLIC'); return articles;
    };
    prisma.knowledgeArticle.updateMany = async query => { assert.deepEqual(query.where.id.in, ['faq-one', 'faq-two']); return { count: 2 }; };
    await searchKnowledgeForBot({ query: { q: 'quasar', threshold: '0', embeddings: 'false' } }, res);
    assert.equal(res.statusCode, 200); assert.equal(res.body.success, true);
    assert.equal(res.body.data.results.length, 2);
    assert.ok(Math.abs(res.body.data.results[0].score - 0.90) < 1e-9);
    assert.ok(Math.abs(res.body.data.results[1].score - 0.80) < 1e-9);
    assert.equal(res.body.data.evidence.ambiguousSources, true); assert.equal(res.body.data.evidence.sufficient, false);
    assert.ok(res.body.data.evidence.reasons.includes('ambiguous_sources')); assert.equal(modelCalls, 0);
  } finally {
    prisma.guildConfig.findUnique = originalConfig; prisma.knowledgeArticle.findMany = originalArticles; prisma.knowledgeArticle.updateMany = originalUpdate;
    globalThis.fetch = originalFetch;
  }
});
