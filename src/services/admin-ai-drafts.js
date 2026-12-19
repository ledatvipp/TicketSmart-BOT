import { prisma } from '../lib/db.js';
import { hasPermission, safeStaff } from '../api/security/policyCore.js';
import { readSummarySource } from './ticket-ai-summary.js';
import { requestAiCompletion } from '../intelligence/ai-completion.js';
import { aiCacheIdentity, resolveAiProviderRuntime } from '../intelligence/aiProvider.js';
import { compactContextJson, digest, economicalConfig, prepareAssistanceInput, runAssistance } from '../intelligence/assistance-budget.js';
import { redactLearningText } from '../smartlearn/resolvedTicketLearning.js';
import { currentCandidateReadAccess } from '../smartlearn/review-access.js';
import { normalizeSmartConfig } from '../api/controllers/configController.js';
import { enqueueBotAction } from './botActionOutbox.js';
import { canReadModerationCase } from '../moderation/source-access.js';

export const ADMIN_DRAFT_KINDS = Object.freeze(['ticket-summary', 'ticket-reply', 'knowledge-revision', 'config-proposal']);
export const ADMIN_CONFIG_FIELDS = Object.freeze(['smartSupportEnabled', 'smartSupportChannelIds', 'smartKnowledgeEnabled', 'smartKnowledgeThreshold', 'smartEvidenceMinTopGap', 'smartLearnEnabled', 'conversationLearningConfig', 'moderationConfig']);
const nestedConfigFields = {
  conversationLearningConfig: ['enabled', 'channelIds', 'helperRoleIds', 'idleSeconds', 'maxMessages'],
  moderationConfig: ['enabled', 'channelIds', 'blockedDomains', 'allowedInviteCodes', 'blockExternalInvites', 'remindersEnabled', 'autoDeleteSpam', 'aiEnabled', 'autoTimeoutSpam', 'slowmodeEnabled'],
};
const instructions = {
  'ticket-summary': 'Tóm tắt yêu cầu, xử lý có bằng chứng, tình trạng hiện tại và thông tin còn thiếu. Đây là ghi chú nội bộ, không gửi người chơi.',
  'ticket-reply': 'Soạn phản hồi ngắn gửi người chơi cho ticket đã chọn. Không tiết lộ ghi chú nội bộ, mật khẩu hoặc thông tin cá nhân. Không hứa bồi thường hoặc nói đã xử lý khi không có bằng chứng.',
  'knowledge-revision': 'Biên tập câu trả lời kiến thức từ candidate đã chọn. Giữ nguồn và giới hạn bằng chứng; nội dung còn phải qua SmartLearn review trước khi xuất bản.',
  'config-proposal': `Trả về content là chuỗi chứa JSON object chỉ chứa thay đổi cấu hình cần thiết, giới hạn khóa: ${ADMIN_CONFIG_FIELDS.join(', ')}. Không đề xuất AI công khai hoặc hình phạt tự động. Ngưỡng FAQ >=0.85, top gap >=0.15. conversationLearningConfig và moderationConfig là object thay đổi một phần, không phải chuỗi JSON. Mọi Discord ID phải là chuỗi giữ nguyên từ nguồn; channelIds và helperRoleIds là mảng chuỗi, không dùng số vì sẽ mất độ chính xác. smartSupportChannelIds là chuỗi CSV. Chỉ gồm trường cần thay đổi; không có thay đổi thì trả {}.`,
};
function fail(message, statusCode = 400) { throw Object.assign(new Error(message), { statusCode }); }
function object(value) {
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { fail('Nội dung phải là JSON hợp lệ'); } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Nội dung phải là JSON object');
  return value;
}
export async function currentAdminActor(user, db = prisma) {
  if (!user?.discordId || user.authKind === 'bot') fail('Yêu cầu tài khoản ADMIN', 403);
  const staff = await db.staff.findUnique({ where: { discordId: String(user.discordId) } });
  if (staff?.role !== 'ADMIN' || !hasPermission(staff, 'config.manage')) fail('Tài khoản không còn quyền ADMIN và config.manage', 403);
  return { ...safeStaff(staff), authKind: 'user' };
}
function checkKind(kind) { if (!ADMIN_DRAFT_KINDS.includes(kind)) fail('Tác vụ AI không được hỗ trợ'); }
function permissionFor(kind, user) {
  const permissions = kind === 'ticket-summary' ? ['ticket.view', 'ticket.viewInternal', 'ticket.workflow']
    : kind === 'ticket-reply' ? ['ticket.view', 'ticket.viewInternal', 'ticket.reply']
    : kind === 'knowledge-revision' ? ['knowledge.view', 'knowledge.manage', 'smartlearn.view', 'smartlearn.review']
    : ['faq.manage', 'smartlearn.review', 'moderation.manage'];
  for (const permission of permissions) if (!hasPermission(user, permission)) fail(`Thiếu quyền ${permission}`, 403);
}
export function validateAdminDraftPayload(kind, value) {
  checkKind(kind);
  if (kind !== 'config-proposal') {
    if (typeof value !== 'string' || !value.trim() || value.length > 1800) fail('Bản nháp phải có từ 1 đến 1.800 ký tự');
    const safe = redactLearningText(value.trim(), 1800);
    if (!safe) fail('Bản nháp không có nội dung hợp lệ');
    return safe;
  }
  const patch = structuredClone(object(value));
  if (Buffer.byteLength(JSON.stringify(patch)) > 6500) fail('Đề xuất cấu hình tối đa 6.500 byte');
  if (!Object.keys(patch).length || Object.keys(patch).some(key => !ADMIN_CONFIG_FIELDS.includes(key))) fail('Đề xuất chứa khóa cấu hình không được phép');
  for (const key of ['smartSupportEnabled', 'smartKnowledgeEnabled', 'smartLearnEnabled']) if (key in patch && typeof patch[key] !== 'boolean') fail(`${key} phải là boolean`);
  for (const [key, allowed] of Object.entries(nestedConfigFields)) if (key in patch) {
    patch[key] = object(patch[key]);
    if (Object.keys(patch[key]).some(field => !allowed.includes(field))) fail(`Khóa ${key} không được phép thay đổi`);
    for (const [field, value] of Object.entries(patch[key])) {
      if (['enabled', 'blockExternalInvites', 'remindersEnabled', 'autoDeleteSpam', 'aiEnabled', 'autoTimeoutSpam', 'slowmodeEnabled'].includes(field) && typeof value !== 'boolean') fail(`${key}.${field} phải là boolean`);
      if (['channelIds', 'helperRoleIds'].includes(field) && (!Array.isArray(value) || value.length > 100 || value.some(id => typeof id !== 'string' || !/^\d{15,22}$/.test(id)))) fail(`${key}.${field} phải là danh sách Discord ID`);
      if (field === 'blockedDomains' && (!Array.isArray(value) || value.length > 100 || value.some(domain => typeof domain !== 'string' || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)))) fail('Danh sách domain không hợp lệ');
      if (field === 'allowedInviteCodes' && (!Array.isArray(value) || value.length > 100 || value.some(code => typeof code !== 'string' || !/^[A-Za-z0-9_-]{2,100}$/.test(code)))) fail('Danh sách mã mời không hợp lệ');
      if (field === 'idleSeconds' && (!Number.isInteger(value) || value < 10 || value > 300)) fail('idleSeconds phải nằm trong 10..300');
      if (field === 'maxMessages' && (!Number.isInteger(value) || value < 5 || value > 50)) fail('maxMessages phải nằm trong 5..50');
    }
  }
  if ('smartSupportChannelIds' in patch && (typeof patch.smartSupportChannelIds !== 'string' || patch.smartSupportChannelIds.length > 1200 || patch.smartSupportChannelIds.split(',').filter(Boolean).length > 50 || patch.smartSupportChannelIds.split(',').filter(Boolean).some(id => !/^\d{15,22}$/.test(id.trim())))) fail('smartSupportChannelIds phải là CSV tối đa 50 Discord ID');
  for (const [key, min, max] of [['smartKnowledgeThreshold', 0.85, 1], ['smartEvidenceMinTopGap', 0.15, 0.25]]) if (key in patch && (!Number.isFinite(patch[key]) || patch[key] < min || patch[key] > max)) fail(`${key} phải nằm trong ${min}..${max}`);
  if (patch.moderationConfig) for (const key of ['aiEnabled', 'autoTimeoutSpam', 'slowmodeEnabled']) if (patch.moderationConfig[key] === true) fail('Không được bật AI hoặc hình phạt tự động từ bản nháp');
  return patch;
}
function selectedConfig(config) { return Object.fromEntries(ADMIN_CONFIG_FIELDS.map(key => [key, config?.[key] ?? null])); }
async function sourceFor({ kind, targetId, user, guildId, db, access = currentCandidateReadAccess }) {
  permissionFor(kind, user);
  if (kind.startsWith('ticket-')) {
    const source = await readSummarySource(targetId, user, db);
    // The installation's ticket table is single-guild. Bind drafts to its configured guild.
    if (process.env.GUILD_ID && process.env.GUILD_ID !== guildId) fail('Ticket không thuộc server hiện tại', 403);
    const routing = await db.ticket.findUnique({ where: { id: targetId }, select: { channelId: true, status: true } });
    if (!routing || (kind === 'ticket-reply' && (!routing.channelId || routing.status === 'closed'))) fail('Ticket đã đóng hoặc không có kênh Discord', 409);
    return { ...source, routing, fingerprint: digest({ source: source.fingerprint, routing }), link: `/tickets/${targetId}` };
  }
  if (kind === 'knowledge-revision') {
    const candidate = await db.knowledgeCandidate.findUnique({ where: { id: targetId }, include: { targetArticle: true, approvedArticle: true } });
    if (!candidate || candidate.guildId !== guildId) fail('Không tìm thấy candidate trong server này', 404);
    if (!(await access(db, candidate, user.discordId)).allowed) fail('Không còn quyền đọc nguồn kiến thức', 403);
    return { candidate, fingerprint: digest(candidate), context: { question: candidate.question, proposedAnswer: candidate.proposedAnswer, article: (candidate.targetArticle || candidate.approvedArticle)?.content, sourceExamples: candidate.sourceExamples, publication: 'Bản biên tập sẽ tạo candidate NEEDS_ADMIN, không tự xuất bản.' }, link: '/knowledge' };
  }
  if (targetId !== guildId) fail('Cấu hình không thuộc server hiện tại', 403);
  const config = await db.guildConfig.findUnique({ where: { guildId } });
  if (!config) fail('Chưa có cấu hình server', 404);
  return { config, fingerprint: digest(selectedConfig(config)), context: selectedConfig(config), link: '/ai' };
}
function serialize(row) { return { ...row, payload: JSON.parse(row.payload), metadata: JSON.parse(row.metadata), result: JSON.parse(row.result), expired: new Date(row.expiresAt).getTime() <= Date.now() }; }
export async function generateAdminDraft({ user, guildId, kind, targetId, prompt = '', db = prisma, complete = requestAiCompletion, gate = runAssistance, resolveRuntime = resolveAiProviderRuntime, access = currentCandidateReadAccess }) {
  const startedAt = Date.now();
  checkKind(kind);
  if (typeof targetId !== 'string' || !targetId.trim() || targetId.length > 128) fail('Hãy chọn nguồn hợp lệ');
  const actor = await currentAdminActor(user, db);
  const source = await sourceFor({ kind, targetId, user: actor, guildId, db, access });
  if (typeof prompt !== 'string' || prompt.length > 2000) fail('Chỉ dẫn tối đa 2.000 ký tự');
  const config = economicalConfig(await db.guildConfig.findUnique({ where: { guildId } }));
  const runtime = await resolveRuntime(config, { purpose: 'admin-draft' });
  if (!runtime) fail('AI provider chưa được cấu hình');
  const input = prepareAssistanceInput({ prompt: `${instructions[kind]}\nYêu cầu quản trị: ${prompt}`, context: compactContextJson(source.context, { preserveFirstMessage: kind.startsWith('ticket-') }) });
  const schema = { type: 'object', additionalProperties: false, required: ['content'], properties: { content: { type: 'string', minLength: 1, maxLength: kind === 'config-proposal' ? 5000 : 1800 } } };
  const result = await gate({ actorKey: `${guildId}:${actor.discordId}`, cacheKey: digest({ purpose: 'admin-draft', identity: aiCacheIdentity(runtime), actor, kind, targetId, source: source.fingerprint, input }), execute: () => complete({ config, purpose: 'admin-draft', adminInitiated: true, instructions: input.instructions, messages: input.messages, schema, maxTokens: 900, disableReasoning: true, temperature: 0.2, retries: 0 }) });
  const payload = validateAdminDraftPayload(kind, result.data?.content);
  // Access may have changed while waiting for the provider.
  const freshActor = await currentAdminActor(user, db);
  const fresh = await sourceFor({ kind, targetId, user: freshActor, guildId, db, access });
  if (fresh.fingerprint !== source.fingerprint) fail('Nguồn đã thay đổi; hãy tạo bản nháp mới', 409);
  const metadata = { usage: result.usage, modelUsed: result.modelUsed, requestedModel: result.requestedModel, cacheHit: result.cacheHit, inputBytes: input.inputBytes, outputTokenLimit: 900, sourceLink: source.link, elapsedMs: Date.now() - startedAt, dataScope: { guildId, kind, targetId, limited: true } };
  return serialize(await db.adminAiDraft.create({ data: { ownerId: actor.discordId, guildId, kind, targetId, payload: JSON.stringify(payload), sourceHash: source.fingerprint, metadata: JSON.stringify(metadata), expiresAt: new Date(Date.now() + 600000) } }));
}
async function readOwned({ id, user, guildId, db, access }, { writable = false } = {}) {
  const actor = await currentAdminActor(user, db);
  const row = await db.adminAiDraft.findFirst({ where: { id, ownerId: actor.discordId, guildId } });
  if (!row) fail('Không tìm thấy bản nháp của tài khoản này', 404);
  checkKind(row.kind);
  permissionFor(row.kind, actor);
  if (writable && (row.status !== 'DRAFT' || new Date(row.expiresAt).getTime() <= Date.now())) fail('Bản nháp hết hạn hoặc đã được duyệt', 409);
  const source = await sourceFor({ kind: row.kind, targetId: row.targetId, user: actor, guildId, db, access });
  if (writable && source.fingerprint !== row.sourceHash) fail('Nguồn đã thay đổi; hãy tạo bản nháp mới', 409);
  return { row, actor, source, sourceChanged: source.fingerprint !== row.sourceHash };
}
export async function getAdminDraft(options) {
  const { row, sourceChanged } = await readOwned({ db: prisma, access: currentCandidateReadAccess, ...options });
  return { ...serialize(row), sourceChanged };
}
export async function editAdminDraft({ id, user, guildId, payload, revision, db = prisma, access = currentCandidateReadAccess }) {
  return db.$transaction(async tx => {
    const { row } = await readOwned({ id, user, guildId, db: tx, access }, { writable: true });
    if (revision !== row.revision) fail('Bản nháp đã được chỉnh ở phiên khác; hãy tải lại', 409);
    const validated = validateAdminDraftPayload(row.kind, payload);
    const changed = await tx.adminAiDraft.updateMany({ where: { id, status: 'DRAFT', revision, expiresAt: { gt: new Date() } }, data: { payload: JSON.stringify(validated), revision: { increment: 1 } } });
    if (changed.count !== 1) fail('Bản nháp đã thay đổi; hãy tải lại', 409);
    return serialize(await tx.adminAiDraft.findUnique({ where: { id } }));
  }, { timeout: 30000 });
}
function mergeConfigPatch(config, payload) {
  const patch = structuredClone(payload);
  for (const key of Object.keys(nestedConfigFields)) if (patch[key]) {
    patch[key] = { ...object(config[key] || '{}'), ...patch[key] };
    if (key === 'moderationConfig') Object.assign(patch[key], { aiEnabled: false, autoTimeoutSpam: false, slowmodeEnabled: false });
  }
  normalizeSmartConfig(patch);
  return patch;
}
export async function approveAdminDraft({ id, user, guildId, confirm, revision, db = prisma, access = currentCandidateReadAccess }) {
  if (confirm !== true) fail('Cần đọc và xác nhận bản nháp');
  return db.$transaction(async tx => {
    const { row, actor, source } = await readOwned({ id, user, guildId, db: tx, access }, { writable: true });
    if (revision !== row.revision) fail('Bản nháp đã thay đổi; hãy tải lại trước khi duyệt', 409);
    const payload = validateAdminDraftPayload(row.kind, JSON.parse(row.payload));
    const now = new Date();
    const claimed = await tx.adminAiDraft.updateMany({ where: { id, ownerId: actor.discordId, guildId, status: 'DRAFT', revision, expiresAt: { gt: now } }, data: { status: 'APPLYING', approvedAt: now } });
    if (claimed.count !== 1) fail('Bản nháp đã được duyệt hoặc hết hạn', 409);
    let result;
    let status = 'APPLIED';
    if (row.kind === 'ticket-summary') {
      await tx.ticket.update({ where: { id: row.targetId }, data: { aiSummary: payload } });
      result = { ticketId: row.targetId, saved: true };
    } else if (row.kind === 'ticket-reply') {
      const delivery = await enqueueBotAction(tx, { dedupeKey: `admin-ai-draft:${id}:reply`, kind: 'admin-ticket-reply', ticketId: row.targetId, channelId: source.routing.channelId, payload: { draftId: id, ticketId: row.targetId, guildId, channelId: source.routing.channelId, actorId: actor.discordId, actorName: actor.username, content: payload, sourceHash: row.sourceHash } });
      result = { deliveryId: delivery.id, sent: false };
      status = 'QUEUED';
    } else if (row.kind === 'knowledge-revision') {
      const original = source.candidate;
      const candidate = await tx.knowledgeCandidate.create({ data: {
        dedupeKey: `admin-ai-draft:${id}`, guildId, clusterKey: original.clusterKey, intentKey: original.intentKey,
        question: original.question, normalizedQuestion: original.normalizedQuestion, questionHash: original.questionHash,
        proposedTitle: original.proposedTitle, proposedAnswer: payload, proposedKeywords: original.proposedKeywords,
        sourceType: original.sourceType, sourceTicketId: original.sourceTicketId, sourceChannelId: original.sourceChannelId,
        sourceMessageId: original.sourceMessageId, sourceUserId: original.sourceUserId, sourceExamples: original.sourceExamples,
        status: 'NEEDS_ADMIN', riskLevel: 'ADMIN_REQUIRED', candidateType: original.targetArticleId || original.approvedArticleId ? 'REVISE_ARTICLE' : 'NEW_ARTICLE',
        targetArticleId: original.targetArticleId || original.approvedArticleId, learningScore: original.learningScore,
        evidenceScore: original.evidenceScore, sourceDiversity: original.sourceDiversity, conflictScore: original.conflictScore,
      } });
      result = { candidateId: candidate.id, published: false, requiresSmartLearnReview: true };
    } else {
      const patch = mergeConfigPatch(source.config, payload);
      await tx.guildConfig.update({ where: { guildId }, data: patch });
      result = { saved: true, fields: Object.keys(patch) };
    }
    await tx.auditLog.create({ data: { actorId: actor.discordId, actorName: actor.username, actorKind: 'admin', action: `admin-ai-draft.${row.kind}.approve`, ...(row.kind.startsWith('ticket-') ? { ticketId: row.targetId } : {}), metadata: JSON.stringify({ draftId: id, revision, sourceHash: row.sourceHash, payloadHash: digest(payload), result }) } });
    return serialize(await tx.adminAiDraft.update({ where: { id }, data: { status, result: JSON.stringify(result), appliedAt: status === 'APPLIED' ? now : null } }));
  }, { timeout: 30000 });
}

export async function validateAdminReplyDelivery({ draftId, guildId, ticketId, channelId, actorId }, db = prisma) {
  const { row, actor, source } = await readOwned({ id: draftId, guildId, user: { discordId: actorId, authKind: 'user' }, db, access: currentCandidateReadAccess });
  if (row.kind !== 'ticket-reply' || row.status !== 'QUEUED' || row.targetId !== ticketId || row.ownerId !== actorId) fail('Bản nháp không còn chờ gửi hoặc không đúng người duyệt', 409);
  if (new Date(row.expiresAt).getTime() <= Date.now()) fail('Bản nháp đã hết hạn trước khi gửi', 409);
  if (source.fingerprint !== row.sourceHash || source.routing.channelId !== channelId) fail('Ticket đã thay đổi trước khi gửi', 409);
  return { content: validateAdminDraftPayload('ticket-reply', JSON.parse(row.payload)), actorId: actor.discordId, actorName: actor.username, draftId, ticketId, channelId, guildId };
}

export async function analyzeAdminModerationCase({ user, guildId, targetId, db = prisma, access = canReadModerationCase, complete = requestAiCompletion, gate = runAssistance, resolveRuntime = resolveAiProviderRuntime }) {
  const startedAt = Date.now();
  const actor = await currentAdminActor(user, db);
  if (!hasPermission(actor, 'moderation.view')) fail('Thiếu quyền moderation.view', 403);
  if (typeof targetId !== 'string' || !targetId.trim() || targetId.length > 128) fail('Hãy chọn trường hợp kiểm duyệt');
  const row = await db.moderationCase.findFirst({ where: { id: targetId, guildId } });
  if (!row) fail('Không tìm thấy trường hợp kiểm duyệt', 404);
  if (!(await access(row, actor.discordId))) fail('Không có quyền đọc tất cả kênh bằng chứng', 403);
  const config = economicalConfig(await db.guildConfig.findUnique({ where: { guildId } }));
  const runtime = await resolveRuntime(config, { purpose: 'admin-draft' });
  if (!runtime) fail('AI provider chưa được cấu hình');
  const input = prepareAssistanceInput({ prompt: 'Phân tích bằng chứng của trường hợp kiểm duyệt được chọn. Nêu giới hạn, dấu hiệu cần staff kiểm tra, đề xuất nhắc nhở nhẹ nhàng. Chỉ đọc, không thực hiện hoặc đề xuất tự động trừng phạt.', context: compactContextJson({ category: row.category, status: row.status, reason: row.reason, evidence: row.evidence }) });
  const result = await gate({ actorKey: `${guildId}:${actor.discordId}`, cacheKey: digest({ purpose: 'moderation-analysis', identity: aiCacheIdentity(runtime), actor, source: row, input }), execute: () => complete({ config, purpose: 'admin-draft', adminInitiated: true, instructions: input.instructions, messages: input.messages, maxTokens: 900, disableReasoning: true, retries: 0, temperature: 0.2 }) });
  const freshActor = await currentAdminActor(user, db);
  const fresh = await db.moderationCase.findFirst({ where: { id: row.id, guildId } });
  if (!fresh || digest(fresh) !== digest(row)) fail('Nguồn đã thay đổi; hãy phân tích lại', 409);
  if (!(await access(fresh, freshActor.discordId))) fail('Không còn quyền đọc tất cả kênh bằng chứng', 403);
  return { response: redactLearningText(result.text, 4000), readOnly: true, sourceLink: '/moderation', usage: result.usage, modelUsed: result.modelUsed, cacheHit: result.cacheHit, inputBytes: input.inputBytes, outputTokenLimit: 900, elapsedMs: Date.now() - startedAt, dataScope: { guildId, kind: 'moderation-analysis', targetId, limited: true } };
}
