import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PrismaClient } from '../src/generated/client/index.js';
import { analyzeAdminModerationCase, approveAdminDraft, editAdminDraft, generateAdminDraft, getAdminDraft, validateAdminDraftPayload, validateAdminReplyDelivery } from '../src/services/admin-ai-drafts.js';
import { createAssistanceGate } from '../src/intelligence/assistance-budget.js';
import { requiresPublicConfirmation } from '../src/smartlearn/review-access.js';
import { validateSchemaValue } from '../src/intelligence/ai-completion.js';
import { canReadModerationCase } from '../src/moderation/source-access.js';
import { PermissionFlagsBits } from 'discord.js';

let db;
let directory;
let sequence = 0;
const guildId = '1390328557040828569';
const actorId = '877921590573166693';
const user = { discordId: actorId, username: 'Admin', role: 'ADMIN', authKind: 'user' };
const runtime = { provider: 'minimax', model: 'configured-model', guildId, purpose: 'admin-draft', keyFingerprint: 'test-key' };
const originalGuild = process.env.GUILD_ID;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'admin-ai-drafts-'));
  const path = join(directory, 'isolated.db');
  const url = `file:${path.replaceAll('\\', '/')}`;
  const migration = spawnSync(process.execPath, [resolve('node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', resolve('prisma/schema.prisma')], { env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8', windowsHide: true });
  assert.equal(migration.status, 0, migration.stderr || 'Isolated migrations failed');
  db = new PrismaClient({ datasources: { db: { url } } });
  process.env.GUILD_ID = guildId;
  await db.staff.create({ data: { discordId: actorId, username: 'Admin', role: 'ADMIN' } });
  await db.guildConfig.create({ data: { guildId, aiAdminOnly: true, smartKnowledgeThreshold: 0.85, smartEvidenceMinTopGap: 0.15, conversationLearningConfig: JSON.stringify({ enabled: false, channelIds: ['1509925929722445864'], helperRoleIds: [] }), moderationConfig: JSON.stringify({ logChannelId: '1509925929722445864', exemptRoleIds: ['1543196526946291783'], blockedDomains: [], aiEnabled: false, autoTimeoutSpam: false }) } });
});
after(async () => {
  await db?.$disconnect();
  if (directory) await rm(directory, { recursive: true, force: true });
  if (originalGuild === undefined) delete process.env.GUILD_ID; else process.env.GUILD_ID = originalGuild;
});
async function ticket() {
  const row = await db.ticket.create({ data: { ticketNum: ++sequence, type: 'Support', creatorId: '123456789012345678', creatorName: 'Player', status: 'open', channelId: '1509925929722445864', messageCount: 1 } });
  await db.message.create({ data: { ticketId: row.id, authorId: row.creatorId, authorName: row.creatorName, content: 'Yêu cầu kiểm tra tiến độ ticket.', timestamp: new Date() } });
  return row;
}
async function generate(kind, targetId, content = 'Staff đang kiểm tra yêu cầu.', extra = {}) {
  return generateAdminDraft({ user, guildId, kind, targetId, db, gate: createAssistanceGate(), resolveRuntime: async () => runtime, complete: async options => { assert.equal(options.purpose, 'admin-draft'); assert.equal(options.adminInitiated, true); assert.equal(options.disableReasoning, true); assert.equal(options.maxTokens, 900); assert.equal(options.retries, 0); validateSchemaValue({ content }, options.schema); return { data: { content }, usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 }, modelUsed: runtime.model }; }, ...extra });
}
const approve = (draft, extra = {}) => approveAdminDraft({ id: draft.id, revision: draft.revision, confirm: true, user, guildId, db, ...extra });

test('durable summary edits require exact revision and approval applies once with audit', async () => {
  const row = await ticket();
  const draft = await generate('ticket-summary', row.id);
  assert.equal(draft.ownerId, actorId);
  assert.equal(draft.status, 'DRAFT');
  assert.ok(new Date(draft.expiresAt).getTime() - Date.now() <= 600000);
  assert.equal((await db.ticket.findUnique({ where: { id: row.id } })).aiSummary, null);
  const edited = await editAdminDraft({ id: draft.id, user, guildId, revision: 1, payload: 'Đã tiếp nhận, chờ thông tin bổ sung.', db });
  assert.equal(edited.revision, 2);
  await assert.rejects(approve(draft), /đã thay đổi/);
  const saved = await approve(edited);
  assert.equal(saved.status, 'APPLIED');
  assert.equal((await db.ticket.findUnique({ where: { id: row.id } })).aiSummary, edited.payload);
  await assert.rejects(approve(edited), /đã được duyệt/);
  assert.equal(await db.auditLog.count({ where: { action: 'admin-ai-draft.ticket-summary.approve', ticketId: row.id } }), 1);
  const fetched = await getAdminDraft({ id: draft.id, user, guildId, db });
  assert.equal(fetched.status, 'APPLIED');
});

test('owner, guild, expiry, source and revoked admin access block reads and approval', async () => {
  const row = await ticket();
  const draft = await generate('ticket-summary', row.id);
  await db.staff.create({ data: { discordId: '777777777777777777', username: 'Other', role: 'ADMIN' } });
  await assert.rejects(getAdminDraft({ id: draft.id, user: { ...user, discordId: '777777777777777777' }, guildId, db }), /Không tìm thấy/);
  await assert.rejects(getAdminDraft({ id: draft.id, user, guildId: 'different-guild', db }), /Không tìm thấy/);
  await db.staff.update({ where: { discordId: actorId }, data: { role: 'SENIOR' } });
  await assert.rejects(approve(draft), /không còn quyền ADMIN/);
  await db.staff.update({ where: { discordId: actorId }, data: { role: 'ADMIN' } });
  await db.message.create({ data: { ticketId: row.id, authorId: row.creatorId, authorName: 'Player', content: 'Thêm bằng chứng mới', timestamp: new Date() } });
  await assert.rejects(approve(draft), /Nguồn đã thay đổi/);
  assert.equal((await getAdminDraft({ id: draft.id, user, guildId, db })).sourceChanged, true);
  const fresh = await generate('ticket-summary', row.id);
  await db.adminAiDraft.update({ where: { id: fresh.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  await assert.rejects(approve(fresh), /hết hạn/);
  await assert.rejects(generate('ticket-summary', row.id, 'ok', { user: { ...user, authKind: 'bot' } }), /ADMIN/);
});

test('invalid edited payload and unsupported kinds cannot introduce actions', () => {
  for (const kind of ['sql', 'roles', 'ban', 'shell', 'moderation-analysis']) assert.throws(() => validateAdminDraftPayload(kind, 'text'), /không được hỗ trợ/);
  for (const payload of [{ aiAdminOnly: false }, { aiProvider: 'minimax' }, { permissions: {} }, { moderationConfig: { logChannelId: '123456789012345678' } }, { moderationConfig: { autoTimeoutSpam: true } }, { smartKnowledgeThreshold: 0.2 }, { smartEvidenceMinTopGap: 0.04 }, { conversationLearningConfig: { enabled: 'yes' } }, { conversationLearningConfig: { channelIds: ['invalid'] } }]) assert.throws(() => validateAdminDraftPayload('config-proposal', payload));
  assert.throws(() => validateAdminDraftPayload('ticket-reply', 'x'.repeat(1801)), /1.800/);
});

test('generation requires a selected source before provider work', async () => {
  await assert.rejects(generate('ticket-summary', undefined), /Hãy chọn nguồn/);
  await assert.rejects(generate('knowledge-revision', ''), /Hãy chọn nguồn/);
});

test('configuration approval validates allowlist and preserves unrelated nested and provider values', async () => {
  const before = await db.guildConfig.findUnique({ where: { guildId } });
  const draft = await generate('config-proposal', guildId, JSON.stringify({ smartSupportEnabled: true, smartKnowledgeThreshold: 0.9, moderationConfig: { remindersEnabled: true }, conversationLearningConfig: { enabled: true } }));
  const applied = await approve(draft);
  assert.equal(applied.status, 'APPLIED');
  const after = await db.guildConfig.findUnique({ where: { guildId } });
  assert.equal(after.aiAdminOnly, true);
  assert.equal(after.aiProvider, before.aiProvider);
  assert.equal(after.openRouterModel, before.openRouterModel);
  assert.equal(after.smartSupportEnabled, true);
  assert.equal(JSON.parse(after.moderationConfig).logChannelId, JSON.parse(before.moderationConfig).logChannelId);
  assert.deepEqual(JSON.parse(after.moderationConfig).exemptRoleIds, JSON.parse(before.moderationConfig).exemptRoleIds);
  assert.equal(JSON.parse(after.moderationConfig).autoTimeoutSpam, false);
  assert.equal(JSON.parse(after.moderationConfig).aiEnabled, false);
  assert.deepEqual(JSON.parse(after.conversationLearningConfig).channelIds, JSON.parse(before.conversationLearningConfig).channelIds);
});

test('ticket reply approval enqueues exactly one durable action and worker rechecks source and actor', async () => {
  const row = await ticket();
  const draft = await generate('ticket-reply', row.id);
  const applied = await approve(draft);
  assert.equal(applied.status, 'QUEUED');
  assert.equal(applied.result.sent, false);
  const delivery = await db.botActionDelivery.findUnique({ where: { id: applied.result.deliveryId } });
  assert.equal(delivery.kind, 'admin-ticket-reply');
  assert.equal(JSON.parse(delivery.payload).draftId, draft.id);
  await assert.rejects(approve(draft), /đã được duyệt/);
  assert.equal(await db.botActionDelivery.count({ where: { dedupeKey: `admin-ai-draft:${draft.id}:reply` } }), 1);
  const binding = { draftId: draft.id, guildId, ticketId: row.id, channelId: row.channelId, actorId };
  assert.equal((await validateAdminReplyDelivery(binding, db)).content, draft.payload);
  await db.ticket.update({ where: { id: row.id }, data: { status: 'closed' } });
  await assert.rejects(validateAdminReplyDelivery(binding, db), /đã đóng/);
});

test('knowledge drafts preserve private provenance and create pending review instead of publishing', async () => {
  const article = await db.knowledgeArticle.create({ data: { slug: `private-${++sequence}`, title: 'Private article', content: 'Existing answer', visibility: 'STAFF_ONLY' } });
  const original = await db.knowledgeCandidate.create({ data: { dedupeKey: `source-${sequence}`, guildId, question: 'Cách kiểm tra yêu cầu?', normalizedQuestion: 'cach kiem tra yeu cau', questionHash: 'source-hash', proposedAnswer: 'Original answer', sourceType: 'RESOLVED_TICKET', sourceTicketId: 'private-ticket', sourceChannelId: '1509925929722445864', sourceExamples: JSON.stringify([{ visibility: 'PRIVATE', requiresPublicationConfirmation: true, sourceTicketId: 'private-ticket' }]), targetArticleId: article.id, candidateType: 'REVISE_ARTICLE', learningScore: 0.8, evidenceScore: 0.8, sourceDiversity: 2 } });
  const access = async () => ({ allowed: true });
  const draft = await generate('knowledge-revision', original.id, 'Biên tập theo bằng chứng đã có.', { access });
  const result = await approve(draft, { access });
  assert.equal(result.result.published, false);
  const candidate = await db.knowledgeCandidate.findUnique({ where: { id: result.result.candidateId }, include: { targetArticle: true } });
  assert.equal(candidate.status, 'NEEDS_ADMIN');
  assert.equal(candidate.riskLevel, 'ADMIN_REQUIRED');
  assert.equal(candidate.sourceExamples, original.sourceExamples);
  assert.equal(requiresPublicConfirmation(candidate), true);
  assert.equal(await db.knowledgeReview.count({ where: { candidateId: candidate.id } }), 0);
  assert.equal((await db.knowledgeArticle.findUnique({ where: { id: article.id } })).content, 'Existing answer');
  await assert.rejects(generate('knowledge-revision', original.id, 'deny', { access: async () => ({ allowed: false }) }), /quyền đọc nguồn/);
});

test('generation rejects source changes during provider response', async () => {
  const row = await ticket();
  await assert.rejects(generate('ticket-summary', row.id, 'Summary', { complete: async () => {
    await db.ticket.update({ where: { id: row.id }, data: { priority: 'urgent' } });
    return { data: { content: 'Summary' }, modelUsed: runtime.model };
  } }), /Nguồn đã thay đổi/);
  assert.equal(await db.adminAiDraft.count({ where: { targetId: row.id } }), 0);
});

test('failed audit rolls back summary and draft claim in the same real database transaction', async () => {
  const row = await ticket();
  const draft = await generate('ticket-summary', row.id);
  const failingAuditDb = {
    $transaction: callback => db.$transaction(tx => callback({ ...tx, auditLog: { create: async () => { throw new Error('Audit unavailable'); } } })),
  };
  await assert.rejects(approve(draft, { db: failingAuditDb }), /Audit unavailable/);
  assert.equal((await db.ticket.findUnique({ where: { id: row.id } })).aiSummary, null);
  assert.equal((await db.adminAiDraft.findUnique({ where: { id: draft.id } })).status, 'DRAFT');
  assert.equal((await approve(draft)).status, 'APPLIED');
});

test('simultaneous approvals can apply a queued reply only once', async () => {
  const row = await ticket();
  const draft = await generate('ticket-reply', row.id);
  const results = await Promise.allSettled([approve(draft), approve(draft)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(await db.botActionDelivery.count({ where: { dedupeKey: `admin-ai-draft:${draft.id}:reply` } }), 1);
  assert.equal(await db.auditLog.count({ where: { action: 'admin-ai-draft.ticket-reply.approve', ticketId: row.id } }), 1);
});

test('moderation analysis checks every evidence channel before the model and again after completion', async () => {
  const channelId = '1509925929722445864';
  const otherChannel = '1502994644450152551';
  const row = await db.moderationCase.create({ data: { dedupeKey: `moderation-${++sequence}`, guildId, channelId, userId: '123456789012345678', category: 'spam', evidence: JSON.stringify([{ channelId, text: 'Visible evidence' }, { channelId: otherChannel, text: 'Private evidence' }]) } });
  const bits = (PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory).toString();
  let denyPrivate = true;
  let calls = 0;
  const request = async path => {
    if (path.endsWith(`/members/${actorId}`)) return { roles: [], user: { id: actorId } };
    if (path.endsWith('/roles')) return [{ id: guildId, permissions: bits }];
    if (path === `/guilds/${guildId}`) return { id: guildId, owner_id: '000000000000000001' };
    if (path.startsWith('/channels/')) {
      const id = path.slice('/channels/'.length);
      return { id, guild_id: guildId, type: 0, permission_overwrites: id === otherChannel && denyPrivate ? [{ id: guildId, type: 0, deny: bits, allow: '0' }] : [] };
    }
    throw new Error('Unexpected transport path');
  };
  const access = (source, id) => canReadModerationCase(source, id, request);
  const options = { user, guildId, targetId: row.id, db, access, gate: createAssistanceGate(), resolveRuntime: async () => runtime, complete: async () => { calls++; return { text: 'Read-only analysis', modelUsed: runtime.model }; } };
  await assert.rejects(analyzeAdminModerationCase(options), /tất cả kênh bằng chứng/);
  assert.equal(calls, 0);
  denyPrivate = false;
  await assert.rejects(analyzeAdminModerationCase({ ...options, gate: createAssistanceGate(), complete: async () => { calls++; denyPrivate = true; return { text: 'Must not return private analysis', modelUsed: runtime.model }; } }), /Không còn quyền đọc/);
  assert.equal(calls, 1);
  denyPrivate = false;
  const analysis = await analyzeAdminModerationCase({ ...options, gate: createAssistanceGate() });
  assert.equal(analysis.readOnly, true);
  assert.equal(analysis.response, 'Read-only analysis');
  assert.equal((await db.moderationCase.findUnique({ where: { id: row.id } })).status, 'PENDING');
});

test('safe configuration proposals permit verified invite policy fields only', () => {
  assert.deepEqual(validateAdminDraftPayload('config-proposal', { moderationConfig: { blockExternalInvites: true, allowedInviteCodes: ['mineRua_123'] } }), { moderationConfig: { blockExternalInvites: true, allowedInviteCodes: ['mineRua_123'] } });
  assert.throws(() => validateAdminDraftPayload('config-proposal', { moderationConfig: { allowedInviteCodes: ['https://discord.gg/private'] } }), /mã mời/);
  assert.throws(() => validateAdminDraftPayload('config-proposal', { moderationConfig: { blockExternalInvites: 'yes' } }), /boolean/);
});
