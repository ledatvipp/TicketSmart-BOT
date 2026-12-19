import crypto from 'node:crypto';
import { prisma } from '../lib/db.js';
import { hasPermission, mergeWhereWithTicketScope } from '../api/security/policyCore.js';
import { requestAiCompletion } from '../intelligence/ai-completion.js';
import { aiCacheIdentity, resolveAiProviderRuntime } from '../intelligence/aiProvider.js';
import { boundedText, compactContextJson, digest, economicalConfig, prepareAssistanceInput, runAssistance } from '../intelligence/assistance-budget.js';
import { redactLearningText } from '../smartlearn/resolvedTicketLearning.js';
import { isAdminAiOnly } from '../intelligence/ai-policy.js';

const signingKey = crypto.randomBytes(32);
const summarySchema = { type: 'object', additionalProperties: false, required: ['summary'], properties: { summary: { type: 'string', minLength: 1, maxLength: 1800 } } };
function fail(message, statusCode = 400) { throw Object.assign(new Error(message), { statusCode }); }
function checkAccess(user, write = false) {
  for (const permission of ['ticket.view', 'ticket.viewInternal', ...(write ? ['ticket.workflow'] : [])]) {
    if (!hasPermission(user, permission)) fail('Bạn không có quyền tóm tắt hoặc lưu nội dung nội bộ của ticket', 403);
  }
}
export async function readSummarySource(ticketId, user, db = prisma) {
  checkAccess(user);
  const ticket = await db.ticket.findFirst({
    where: mergeWhereWithTicketScope({ id: ticketId }, user),
    select: { id: true, ticketNum: true, creatorId: true, optionId: true, type: true, status: true, priority: true, formData: true, aiSummary: true, messageCount: true, lastMessageAt: true,
      _count: { select: { messages: true } },
      messages: { take: 12, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], select: { id: true, authorId: true, isBot: true, isInternal: true, content: true, timestamp: true } },
    },
  });
  if (!ticket) fail('Không tìm thấy ticket', 404);
  const first = await db.message.findFirst({ where: { ticketId }, orderBy: [{ timestamp: 'asc' }, { id: 'asc' }], select: { id: true, authorId: true, isBot: true, isInternal: true, content: true, timestamp: true } });
  const rows = ticket.messages.slice().reverse();
  if (first && !rows.some(row => row.id === first.id)) rows.unshift(first);
  const fingerprint = digest({ ...ticket, messages: rows });
  const context = {
    ticketNum: ticket.ticketNum, status: ticket.status, priority: ticket.priority, type: redactLearningText(ticket.type, 100),
    form: boundedText(redactLearningText(ticket.formData, 650), 650), totalMessages: ticket._count.messages, sampleMessages: rows.length,
    scope: 'Tin đầu tiên và tối đa 12 tin mới nhất; không phải toàn bộ transcript. Tin nội bộ chỉ dành cho staff.',
    messages: rows.map(row => ({ sender: row.isBot ? 'bot' : row.authorId === ticket.creatorId ? 'người tạo' : 'người tham gia', internal: row.isInternal, at: row.timestamp, text: boundedText(redactLearningText(row.content, 300), 250) })),
  };
  return { ticket, fingerprint, context };
}
function signPreview(claims) {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = crypto.createHmac('sha256', signingKey).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function verifyPreview(token) {
  if (typeof token !== 'string' || token.length > 16000) fail('Bản duyệt tóm tắt không hợp lệ');
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) fail('Bản duyệt tóm tắt không hợp lệ');
  const expected = crypto.createHmac('sha256', signingKey).update(payload).digest();
  const received = Buffer.from(signature, 'base64url');
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) fail('Bản duyệt đã thay đổi hoặc hết hiệu lực');
  let claims;
  try { claims = JSON.parse(Buffer.from(payload, 'base64url')); } catch { fail('Bản duyệt không hợp lệ'); }
  if (!Number.isFinite(claims.expires) || claims.expires <= Date.now()) fail('Bản duyệt đã hết hạn; hãy tạo tóm tắt mới', 409);
  return claims;
}
export async function previewTicketSummary({ ticketId, user, guildId, db = prisma, complete = requestAiCompletion, gate = runAssistance, resolveRuntime = resolveAiProviderRuntime }) {
  const source = await readSummarySource(ticketId, user, db);
  const config = economicalConfig((await db.guildConfig.findUnique({ where: { guildId } })) || { guildId });
  if (isAdminAiOnly(config) && (user?.role !== 'ADMIN' || !hasPermission(user, 'config.manage'))) fail('AI chỉ phục vụ quản trị viên', 403);
  const runtime = await resolveRuntime(config, { purpose: 'ticket-summary' });
  if (!runtime) fail('AI provider chưa được cấu hình');
  const input = prepareAssistanceInput({ prompt: `Tóm tắt ticket #${source.ticket.ticketNum}: yêu cầu, xử lý đã thực hiện có bằng chứng, tình trạng hiện tại, thông tin còn thiếu và bước tiếp theo. Không suy đoán hoặc hứa hoàn tiền.`, context: compactContextJson(source.context, { preserveFirstMessage: true }) });
  const result = await gate({ actorKey: `${guildId}:${user.discordId}`, cacheKey: digest({ identity: aiCacheIdentity(runtime), actor: user, source: source.fingerprint, input }), execute: () => complete({ config, purpose: 'ticket-summary', instructions: input.instructions, messages: input.messages, schema: summarySchema, maxTokens: 900, disableReasoning: true, retries: 0, temperature: 0.2 }) });
  const summary = redactLearningText(result.data.summary, 1800);
  if (!summary) fail('AI chưa trả về tóm tắt hợp lệ', 502);
  const claims = { ticketId, actorId: user.discordId, guildId, source: source.fingerprint, summary, expires: Date.now() + 600000 };
  return { summary, previewToken: signPreview(claims), expiresAt: new Date(claims.expires).toISOString(), usage: result.usage, cacheHit: result.cacheHit, modelUsed: result.modelUsed, inputBytes: input.inputBytes, outputTokenLimit: 900 };
}
export async function applyTicketSummary({ ticketId, user, guildId, previewToken, confirm, db = prisma }) {
  checkAccess(user, true);
  if (confirm !== true) fail('Cần xác nhận lưu bản tóm tắt đã đọc');
  const claims = verifyPreview(previewToken);
  if (claims.ticketId !== ticketId || claims.actorId !== user.discordId || claims.guildId !== guildId) fail('Bản duyệt không thuộc ticket hoặc tài khoản này', 403);
  return db.$transaction(async tx => {
    const current = await readSummarySource(ticketId, user, tx);
    if (current.fingerprint !== claims.source) fail('Ticket đã thay đổi; hãy tạo tóm tắt mới trước khi lưu', 409);
    const ticket = await tx.ticket.update({ where: { id: ticketId }, data: { aiSummary: claims.summary } });
    await tx.auditLog.create({ data: { ticketId, actorId: String(user.discordId), actorName: String(user.username), actorKind: 'user', action: 'ticket.ai-summary.approve', metadata: JSON.stringify({ sourceFingerprint: claims.source, summaryHash: digest(claims.summary) }) } });
    return ticket;
  });
}
