import { PermissionsBitField } from 'discord.js';
import { hasPermission, parseAllowedOptions } from '../api/security/policyCore.js';
import { supportIds } from '../intelligence/support-config.js';

function json(value) { if (Array.isArray(value)) return value; try { const rows = JSON.parse(value || '[]'); return Array.isArray(rows) ? rows : []; } catch { return []; } }
export function candidateSourceChannels(candidate) {
  return [...new Set([candidate.sourceChannelId, ...json(candidate.sourceExamples).flatMap(row => [row.sourceChannelId, ...(row.provenance || []).map(item => item.channelId)])].filter(Boolean))];
}
export function requiresPublicConfirmation(candidate) {
  return Boolean(candidate.targetArticle?.visibility && candidate.targetArticle.visibility !== 'PUBLIC') || String(candidate.sourceType || '').includes('TICKET') || Boolean(candidate.sourceTicketId) || json(candidate.sourceExamples).some(row => row.visibility === 'PRIVATE' || row.requiresPublicationConfirmation || String(row.sourceType || '').includes('TICKET'));
}
export async function currentTranscriptAccess(prisma, candidate, channelId, { staff, nativeAdmin = false } = {}) {
  const config = await prisma.guildConfig.findUnique({ where: { guildId: candidate.guildId } });
  if (config?.guildId !== candidate.guildId || (process.env.GUILD_ID && process.env.GUILD_ID !== candidate.guildId)) return false;
  const examples = json(candidate.sourceExamples).filter(row => row.sourceChannelId === channelId || (row.provenance || []).some(source => source.channelId === channelId));
  const ticketIds = [...new Set([candidate.sourceChannelId === channelId ? candidate.sourceTicketId : null, ...examples.map(row => row.sourceTicketId)].filter(Boolean))];
  if (!ticketIds.length || examples.some(row => !row.sourceTicketId)) return false;
  for (const ticketId of ticketIds) {
    const ticket = await prisma.ticket.findUnique({ where: { id: ticketId } });
    if (!ticket || ticket.status !== 'closed' || ticket.channelId !== channelId) return false;
    if (!nativeAdmin && (!staff || !hasPermission(staff, 'ticket.view') || (staff.allOptions !== true && parseAllowedOptions(staff.allowedOptions) !== null && !parseAllowedOptions(staff.allowedOptions).includes(ticket.optionId)))) return false;
    const sourceRows = examples.filter(row => row.sourceTicketId === ticketId);
    const provenance = sourceRows.flatMap(row => row.provenance || []).filter(row => row.channelId === channelId);
    const recordIds = [...new Set(provenance.map(row => row.recordId).filter(Boolean))];
    const messageIds = [...new Set([candidate.sourceTicketId === ticketId ? candidate.sourceMessageId : null, ...sourceRows.flatMap(row => [row.sourceMessageId, ...(row.sourceMessageIds || [])]), ...provenance.map(row => row.messageId)].filter(Boolean))];
    if (!recordIds.length && !messageIds.length) return false;
    const records = await prisma.message.findMany({ where: { ticketId, isInternal: false, OR: [{ id: { in: [...recordIds, ...messageIds] } }, { discordMessageId: { in: messageIds } }] }, select: { id: true, discordMessageId: true } });
    if (recordIds.some(id => !records.some(row => row.id === id)) || messageIds.some(id => !records.some(row => row.id === id || row.discordMessageId === id))) return false;
  }
  return true;
}
export function channelPermissions(guild, roles, member, channel) {
  if (guild.owner_id === member.user?.id) return new PermissionsBitField(PermissionsBitField.All);
  const ids = new Set([guild.id, ...(member.roles || [])]);
  let bits = roles.filter(role => ids.has(role.id)).reduce((value, role) => value | BigInt(role.permissions || 0), 0n);
  if (new PermissionsBitField(bits).has('Administrator')) return new PermissionsBitField(PermissionsBitField.All);
  const overwrites = channel.permission_overwrites || [];
  const everyone = overwrites.find(row => row.id === guild.id);
  if (everyone) bits = (bits & ~BigInt(everyone.deny || 0)) | BigInt(everyone.allow || 0);
  let deny = 0n; let allow = 0n;
  for (const row of overwrites.filter(row => Number(row.type) === 0 && row.id !== guild.id && ids.has(row.id))) { deny |= BigInt(row.deny || 0); allow |= BigInt(row.allow || 0); }
  bits = (bits & ~deny) | allow;
  const personal = overwrites.find(row => Number(row.type) === 1 && row.id === member.user?.id);
  if (personal) bits = (bits & ~BigInt(personal.deny || 0)) | BigInt(personal.allow || 0);
  return new PermissionsBitField(bits);
}
export async function discordRead(path) {
  if (!process.env.BOT_TOKEN) throw new Error('Không thể xác minh quyền Discord hiện tại');
  const response = await fetch(`https://discord.com/api/v10${path}`, { headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` }, signal: AbortSignal.timeout(8000) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = new Error('Nguồn không còn truy cập được hoặc chưa xác minh được quyền Discord');
    if (response.status === 404 && body.code === 10003) error.code = 10003;
    throw error;
  }
  return response.json();
}
export async function currentReviewerAccess(prisma, candidate, reviewerId, { read = discordRead, purpose = 'review' } = {}) {
  const [config, staff, cluster, guild, roles, member] = await Promise.all([
    prisma.guildConfig.findUnique({ where: { guildId: candidate.guildId } }),
    prisma.staff.findUnique({ where: { discordId: reviewerId } }),
    candidate.clusterKey ? prisma.cluster.findUnique({ where: { key: candidate.clusterKey } }).catch(() => null) : null,
    read(`/guilds/${candidate.guildId}`), read(`/guilds/${candidate.guildId}/roles`), read(`/guilds/${candidate.guildId}/members/${reviewerId}`),
  ]);
  if (purpose === 'review' && staff?.role === 'VIEWER') return { allowed: false, isAdmin: false, reason: 'Tài khoản VIEWER không được duyệt kiến thức' };
  const base = channelPermissions(guild, roles, member, {});
  const isAdmin = base.has('Administrator') || supportIds(config?.smartLearnAdminRoleIds).some(id => member.roles.includes(id)) || staff?.role === 'ADMIN';
  const reviewerRoles = [...supportIds(config?.smartLearnReviewerRoleIds), ...supportIds(cluster?.staffRoleIds), ...supportIds(config?.staffRoleId)];
  const permitted = purpose === 'read'
    ? base.has('Administrator') || (staff && hasPermission(staff, 'ticket.view'))
    : purpose === 'view'
    ? staff && hasPermission(staff, 'smartlearn.view')
    : isAdmin || (staff && hasPermission(staff, 'smartlearn.review')) || reviewerRoles.some(id => member.roles.includes(id));
  if (!permitted) return { allowed: false, isAdmin: false, reason: 'Bạn không còn quyền duyệt kiến thức' };
  const sourceIds = candidateSourceChannels(candidate);
  if (!sourceIds.length) return { allowed: false, isAdmin, reason: 'Candidate thiếu nguồn để xác minh quyền đọc' };
  for (const id of sourceIds) {
    if (purpose === 'read' && !await currentTranscriptAccess(prisma, candidate, id, { staff, nativeAdmin: base.has('Administrator') })) return { allowed: false, isAdmin, reason: 'Bạn không còn quyền đọc transcript ticket nguồn' };
    let source;
    try { source = await read(`/channels/${id}`); }
    catch (error) {
      if (error.code !== 10003 || !await currentTranscriptAccess(prisma, candidate, id, { staff, nativeAdmin: base.has('Administrator') })) throw error;
      continue;
    }
    if (source.guild_id !== candidate.guildId) return { allowed: false, isAdmin, reason: 'Nguồn không thuộc server này' };
    if ([10, 11, 12].includes(source.type)) {
      if (source.type === 12) await read(`/channels/${id}/thread-members/${reviewerId}`);
      source = await read(`/channels/${source.parent_id}`);
    }
    if (!channelPermissions(guild, roles, member, source).has(['ViewChannel', 'ReadMessageHistory'])) return { allowed: false, isAdmin, reason: 'Bạn phải có quyền đọc tất cả kênh nguồn của candidate' };
  }
  return { allowed: true, isAdmin, config };
}
export function currentCandidateReadAccess(prisma, candidate, reviewerId, options = {}) {
  return currentReviewerAccess(prisma, candidate, reviewerId, { ...options, purpose: 'view' });
}
export function candidateReadChecker(prisma, userId) {
  const snapshot = new Map();
  const read = path => {
    if (!snapshot.has(path)) snapshot.set(path, discordRead(path));
    return snapshot.get(path);
  };
  return candidate => currentCandidateReadAccess(prisma, candidate, userId, { read }).catch(() => ({ allowed: false }));
}

export async function botCanReadCandidate(guild, candidate, member) {
  const channels = candidateSourceChannels(candidate);
  if (!channels.length || !member) return false;
  await guild.roles.fetch();
  for (const id of channels) {
    let source;
    try { source = await guild.channels.fetch(id, { force: true }); }
    catch (error) {
      if (error.code !== 10003 || !member.user) return false;
      const { prisma } = await import('../lib/db.js');
      const staff = await prisma.staff.findUnique({ where: { discordId: member.id } });
      if (!await currentTranscriptAccess(prisma, candidate, id, { staff, nativeAdmin: member.id === guild.ownerId || member.permissions.has('Administrator') })) return false;
      continue;
    }
    if (source?.isThread?.() && (!source.parentId || !await guild.channels.fetch(source.parentId, { force: true }).catch(() => null))) return false;
    if (!source?.permissionsFor(member)?.has(['ViewChannel', 'ReadMessageHistory'])) return false;
    if (source.type === 12 && !member.permissions.has('Administrator')) {
      const membership = await source.members.fetch({ member: member.id, force: true }).catch(() => null);
      if (!membership) return false;
    }
  }
  return true;
}
