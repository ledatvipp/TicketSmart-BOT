import { previewTicketSummary, applyTicketSummary } from '../../services/ticket-ai-summary.js';
import { emit } from '../../lib/realtime.js';

function options(req) {
  const guildId = String(process.env.GUILD_ID || '').trim();
  if (!guildId) throw Object.assign(new Error('GUILD_ID chưa cấu hình'), { statusCode: 400 });
  return { ticketId: req.params.id, user: req.user, guildId };
}
export async function previewSummary(req, res, next) {
  try { res.json({ success: true, data: await previewTicketSummary(options(req)) }); }
  catch (error) { next(error); }
}
export async function approveSummary(req, res, next) {
  try {
    const ticket = await applyTicketSummary({ ...options(req), previewToken: req.body?.previewToken, confirm: req.body?.confirm });
    // Room events follow the existing access-filtered ticket channel contract.
    emit('ticket:updated', { id: ticket.id, optionId: ticket.optionId, aiSummary: ticket.aiSummary, isInternal: true });
    res.json({ success: true, data: { id: ticket.id, aiSummary: ticket.aiSummary } });
  } catch (error) { next(error); }
}
