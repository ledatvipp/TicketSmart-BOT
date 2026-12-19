import { PermissionFlagsBits as P } from 'discord.js';
import { isPublicChannel } from '../../moderation/policy.js';
import { exemptMember } from './moderation-observer.js';
export const ACTION_PERMISSION = Object.freeze({ warn: P.ModerateMembers, warnings: P.ModerateMembers, mute: P.ModerateMembers, unmute: P.ModerateMembers, kick: P.KickMembers, ban: P.BanMembers, unban: P.BanMembers, clear: P.ManageMessages, deletemessage: P.ManageMessages });
export async function resolveContext(client, action) {
  const guild = await client.guilds.fetch(action.guildId);
  const channel = await guild.channels.fetch(action.channelId, { force: true });
  await guild.roles.fetch();
  const me = await guild.members.fetchMe({ force: true });
  if (!channel || !channel.isTextBased?.()) throw new Error('Kênh không còn tồn tại hoặc không hỗ trợ tin nhắn');
  return { guild, channel, me };
}
export async function assertManualPermission(context, action, cfg, staffRoleId) {
  const { guild, channel, me } = context;
  const actor = await guild.members.fetch({ user: action.actorId, force: true });
  const permission = ACTION_PERMISSION[action.action];
  if (!permission || !actor.permissions.has(permission) || !channel.permissionsFor(actor)?.has(P.ViewChannel)) throw new Error('Người thao tác không còn đủ quyền Discord');
  if (!me.permissions.has(permission)) throw new Error('Bot thiếu quyền Discord cần thiết');
  if (['clear', 'deletemessage'].includes(action.action)) {
    const inSelectedOrAdmin = cfg.channelIds.includes(channel.id) || actor.permissions.has(P.Administrator);
    if (!isPublicChannel(channel, guild) || !inSelectedOrAdmin) throw new Error('Chỉ dọn kênh công khai đã chọn');
    if (!channel.permissionsFor(actor)?.has([P.ManageMessages, P.ReadMessageHistory]) || !channel.permissionsFor(me)?.has([P.ManageMessages, P.ReadMessageHistory])) throw new Error('Thiếu quyền quản lý và đọc tin nhắn trong kênh');
    return { actor, target: null };
  }
  if (action.action === 'unban') return { actor, target: null };
  const target = await guild.members.fetch({ user: action.userId, force: true });
  if (action.action !== 'warnings' && (target.id === guild.ownerId || target.permissions.has(P.Administrator) || target.user.bot || target.id === actor.id || (actor.id !== guild.ownerId && actor.roles.highest.comparePositionTo(target.roles.highest) <= 0) || me.roles.highest.comparePositionTo(target.roles.highest) <= 0)) throw new Error('Vai trò của thành viên không cho phép thao tác');
  return { actor, target };
}
