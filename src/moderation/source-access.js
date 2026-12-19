import axios from 'axios';
import { PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import { parseJson, validId } from './config.js';
export async function canReadModerationCase(row, userId, request = discordRead) {
  const sources = [...new Set([row.channelId, ...parseJson(row.evidence, []).map((e) => e.channelId).filter(Boolean)])];
  if (!sources.length || sources.some((id) => !validId(id))) return false;
  for (const channelId of sources) if (!(await canReadSource(row.guildId, channelId, userId, request))) return false;
  return true;
}
export const discordRead = async (path) => {
  const response = await axios.get(`https://discord.com/api/v10${path}`, { headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` }, timeout: 10_000 }); return response.data;
};
export async function assertNativeActor({ guildId, channelId, actorId, userId, action, exemptRoleIds = [] }, request = discordRead) {
  const flags = { warn: 'ModerateMembers', review: 'ModerateMembers', mute: 'ModerateMembers', unmute: 'ModerateMembers', kick: 'KickMembers', ban: 'BanMembers', unban: 'BanMembers', clear: 'ManageMessages', deletemessage: 'ManageMessages' };
  const [actor, roles, guild] = await Promise.all([request(`/guilds/${guildId}/members/${actorId}`), request(`/guilds/${guildId}/roles`), request(`/guilds/${guildId}`)]);
  const permissions = new PermissionsBitField(roles.filter((r) => r.id === guildId || actor.roles.includes(r.id)).reduce((bits, r) => bits | BigInt(r.permissions), 0n));
  if (!flags[action] || (actorId !== guild.owner_id && !permissions.has(PermissionFlagsBits[flags[action]])) || !(await canReadSource(guildId, channelId, actorId, request))) throw Object.assign(new Error('Bạn không có đủ quyền Discord hiện tại'), { status: 403 });
  if (['review', 'clear', 'deletemessage', 'unban'].includes(action)) return;
  const target = await request(`/guilds/${guildId}/members/${userId}`);
  const targetRoles = roles.filter((r) => target.roles.includes(r.id));
  const actorPosition = Math.max(0, ...roles.filter((r) => actor.roles.includes(r.id)).map((r) => r.position));
  const targetPosition = Math.max(0, ...targetRoles.map((r) => r.position));
  if (actorId === userId || userId === guild.owner_id || target.user?.bot || targetRoles.some((r) => new PermissionsBitField(BigInt(r.permissions)).has(PermissionFlagsBits.Administrator)) || (actorId !== guild.owner_id && actorPosition <= targetPosition)) throw Object.assign(new Error('Vai trò của thành viên không cho phép thao tác'), { status: 403 });
}
export async function canReadSource(guildId, channelId, userId, request = async (path) => {
  const response = await axios.get(`https://discord.com/api/v10${path}`, { headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` }, timeout: 10_000 }); return response.data;
}) {
  try {
    const [member, roles, channel, guild] = await Promise.all([request(`/guilds/${guildId}/members/${userId}`), request(`/guilds/${guildId}/roles`), request(`/channels/${channelId}`), request(`/guilds/${guildId}`)]);
    if (channel.guild_id !== guildId) return false;
    if (guild.owner_id === userId) return true;
    const roleIds = new Set([guildId, ...member.roles]);
    let bits = roles.filter((r) => roleIds.has(r.id)).reduce((b, r) => b | BigInt(r.permissions), 0n);
    if (new PermissionsBitField(bits).has(PermissionFlagsBits.Administrator)) return true;
    let permissionChannel = channel;
    if ([10, 11, 12].includes(channel.type)) {
      if (!channel.parent_id) return false;
      permissionChannel = await request(`/channels/${channel.parent_id}`);
      if (permissionChannel.guild_id !== guildId) return false;
    }
    const overwrites = permissionChannel.permission_overwrites || [];
    const everyone = overwrites.find((o) => o.id === guildId);
    if (everyone) bits = (bits & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
    const roleRows = overwrites.filter((o) => o.type === 0 && o.id !== guildId && roleIds.has(o.id));
    bits = (bits & ~roleRows.reduce((b, r) => b | BigInt(r.deny), 0n)) | roleRows.reduce((b, r) => b | BigInt(r.allow), 0n);
    const own = overwrites.find((o) => o.type === 1 && o.id === userId);
    if (own) bits = (bits & ~BigInt(own.deny)) | BigInt(own.allow);
    const effective = new PermissionsBitField(bits);
    if (!effective.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) return false;
    if (channel.type === 12 && !effective.has(PermissionFlagsBits.ManageThreads)) {
      const membership = await request(`/channels/${channelId}/thread-members/${userId}`);
      if (membership.user_id !== userId) return false;
    }
    return true;
  } catch { return false; }
}
