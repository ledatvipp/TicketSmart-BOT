import { PermissionFlagsBits } from 'discord.js';
import { normalizeModerationConfig } from '../../moderation/config.js';
import { isSelectedModerationChannel, spamEvidence, blockedDomain, discordInviteCodes, toxicEvidence, warEvidence } from '../../moderation/policy.js';
import { isAdminAiOnly } from '../../intelligence/ai-policy.js';
import { moderationRequest } from './moderation-client.js';
import logger from '../utils/logger.js';
let pending = 0;
const histories = new Map();
const channelHistories = new Map();
export function exemptMember(member, cfg, staffRoleId) {
  return !member || member.user?.bot || member.id === member.guild?.ownerId || member.permissions?.has(PermissionFlagsBits.Administrator) || [...cfg.exemptRoleIds, staffRoleId].filter(Boolean).some((id) => member.roles.cache.has(id));
}
export function buildModerationObservation(message, rawCfg, now = Date.now()) {
  const cfg = normalizeModerationConfig(rawCfg?.moderationConfig);
  if (!cfg.enabled || message.author?.bot || message.webhookId || exemptMember(message.member, cfg, rawCfg.staffRoleId) || !isSelectedModerationChannel(message.channel, message.guild, cfg)) return null;
  const input = { guildId: message.guildId || message.guild.id, channelId: message.channelId, userId: message.author.id, messageId: message.id, createdTimestamp: message.editedTimestamp || message.createdTimestamp, content: message.content || '' };
  if (!isAdminAiOnly(rawCfg)) return input;
  const key = `${input.guildId}:${input.userId}`;
  for (const [oldKey, rows] of histories) if (!rows.length || now - rows.at(-1).at > 60_000) histories.delete(oldKey);
  if (histories.size >= 5000 && !histories.has(key)) return null;
  const previous = (histories.get(key) || []).filter(row => now - row.at <= 30_000 && cfg.channelIds.includes(row.channelId));
  if (previous.some(row => row.messageId === input.messageId && row.content === input.content)) return null;
  const at = Number.isFinite(input.createdTimestamp) && Math.abs(now - input.createdTimestamp) <= 300_000 ? input.createdTimestamp : now;
  const rows = [...previous.filter(row => row.messageId !== input.messageId), { messageId: input.messageId, channelId: input.channelId, content: input.content.slice(0, 4000), at }].slice(-40);
  histories.set(key, rows);

  const channelKey = `${input.guildId}:${input.channelId}`;
  for (const [oldChannelKey, cRows] of channelHistories) if (!cRows.length || now - cRows.at(-1).at > 90_000) channelHistories.delete(oldChannelKey);
  const prevChannel = (channelHistories.get(channelKey) || []).filter(row => now - row.at <= 60_000 && row.channelId === input.channelId);
  const channelRows = [...prevChannel.filter(row => row.messageId !== input.messageId), { messageId: input.messageId, channelId: input.channelId, userId: input.userId, content: input.content.slice(0, 4000), at }].slice(-40);
  if (channelHistories.size < 1000 || channelHistories.has(channelKey)) channelHistories.set(channelKey, channelRows);

  const hasSpam = spamEvidence(rows, now).length > 0;
  const hasBlockedDomain = Boolean(blockedDomain(input.content, cfg.blockedDomains));
  const hasExternalInvite = Boolean(cfg.blockExternalInvites && discordInviteCodes(input.content).some(code => !cfg.allowedInviteCodes.includes(code)));
  const hasToxic = Boolean(cfg.antiToxicEnabled !== false && toxicEvidence(input.content, cfg));
  const warRows = cfg.antiWarEnabled !== false ? warEvidence(channelRows, now, cfg) : [];

  if (!hasSpam && !hasBlockedDomain && !hasExternalInvite && !hasToxic && !warRows.length) return null;
  return warRows.length ? { ...input, history: rows, channelHistory: channelRows } : { ...input, history: rows };
}
export function observeModerationMessage(message, rawCfg) {
  const input = buildModerationObservation(message, rawCfg);
  if (!input || pending >= 100) return;
  pending++;
  void moderationRequest('post', '/observe', input).catch((e) => logger.warn('[Moderation] Quan sát lỗi:', e.message)).finally(() => pending--);
}
