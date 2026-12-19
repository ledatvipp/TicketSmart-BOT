import { prisma } from '../../lib/db.js';
import { analyzeAdminModerationCase, approveAdminDraft, currentAdminActor, editAdminDraft, generateAdminDraft, getAdminDraft } from '../../services/admin-ai-drafts.js';
import { candidateReadChecker } from '../../smartlearn/review-access.js';
import { mergeWhereWithTicketScope } from '../security/policyCore.js';
import { canReadModerationCase, discordRead } from '../../moderation/source-access.js';

function guildId() {
  const value = String(process.env.GUILD_ID || '').trim();
  if (!value) throw Object.assign(new Error('GUILD_ID chưa cấu hình'), { statusCode: 400 });
  return value;
}
function handler(run) {
  return async (req, res) => {
    try { res.json({ success: true, data: await run(req) }); }
    catch (error) { res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : 'Không xử lý được bản nháp AI' }); }
  };
}
const options = req => ({ user: req.user, guildId: guildId(), id: req.params.id });
export const createDraft = handler(req => generateAdminDraft({ ...options(req), kind: req.body?.kind, targetId: req.body?.targetId, prompt: req.body?.prompt }));
export const readDraft = handler(req => getAdminDraft(options(req)));
export const updateDraft = handler(req => editAdminDraft({ ...options(req), payload: req.body?.payload, revision: req.body?.revision }));
export const approveDraft = handler(req => approveAdminDraft({ ...options(req), confirm: req.body?.confirm, revision: req.body?.revision }));
export const listDraftTargets = handler(async req => {
  const user = await currentAdminActor(req.user);
  const guild = guildId();
  const kind = req.query.kind;
  if (kind === 'config-proposal') return [{ id: guild, label: 'Cấu hình FAQ / thu thập Q&A / kiểm duyệt', sourceLink: '/ai' }];
  if (kind === 'ticket-summary' || kind === 'ticket-reply') {
    const tickets = await prisma.ticket.findMany({ where: mergeWhereWithTicketScope(kind === 'ticket-reply' ? { status: { not: 'closed' }, channelId: { not: null } } : {}, user), orderBy: { openedAt: 'desc' }, take: 50, select: { id: true, ticketNum: true, type: true, status: true } });
    return tickets.map(ticket => ({ id: ticket.id, label: `#${ticket.ticketNum} · ${ticket.type} · ${ticket.status}`, sourceLink: `/tickets/${ticket.id}` }));
  }
  if (kind === 'knowledge-revision') {
    const candidates = await prisma.knowledgeCandidate.findMany({ where: { guildId: guild }, orderBy: { updatedAt: 'desc' }, take: 30, include: { targetArticle: true } });
    const rows = [];
    const canRead = candidateReadChecker(prisma, user.discordId);
    for (const candidate of candidates) if ((await canRead(candidate)).allowed) rows.push({ id: candidate.id, label: `${candidate.question.slice(0, 100)} · ${candidate.status}`, sourceLink: '/knowledge' });
    return rows;
  }
  if (kind === 'moderation-analysis') {
    const cases = await prisma.moderationCase.findMany({ where: { guildId: guild }, orderBy: { createdAt: 'desc' }, take: 30 });
    const rows = [];
    const snapshot = new Map();
    const read = path => { if (!snapshot.has(path)) snapshot.set(path, discordRead(path)); return snapshot.get(path); };
    for (const row of cases) if (await canReadModerationCase(row, user.discordId, read).catch(() => false)) rows.push({ id: row.id, label: `${row.category} · ${row.status} · ${row.id}`, sourceLink: '/moderation' });
    return rows;
  }
  throw Object.assign(new Error('Tác vụ không được hỗ trợ'), { statusCode: 400 });
});
export const listDrafts = handler(async req => {
  const user = await currentAdminActor(req.user);
  const rows = await prisma.adminAiDraft.findMany({ where: { guildId: guildId(), ownerId: user.discordId }, take: 30, orderBy: { createdAt: 'desc' }, select: { id: true, kind: true, targetId: true, status: true, expiresAt: true, createdAt: true } });
  return rows;
});
export const analyzeModerationCase = handler(req => analyzeAdminModerationCase({ ...options(req), targetId: req.body?.targetId }));
