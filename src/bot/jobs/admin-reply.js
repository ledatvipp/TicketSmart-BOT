import axios from 'axios';
import { createHash } from 'node:crypto';
import { EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';

export async function executeAdminReply(client, action, { readApproved = async (draftId) => {
  const { data } = await axios.get(`${process.env.API_URL || `http://localhost:${process.env.PORT || 3001}`}/api/auto-actions/admin-reply/${encodeURIComponent(draftId)}`, { headers: { 'X-Bot-Secret': process.env.BOT_API_SECRET }, timeout: 10000 });
  if (!data.success) throw new Error('Không xác minh được bản duyệt');
  return data.data;
} } = {}) {
  const guild = await client.guilds.fetch(action.guildId);
  const channel = await guild.channels.fetch(action.channelId, { force: true });
  const me = await guild.members.fetchMe({ force: true });
  if (!channel?.isTextBased?.() || channel.guildId !== action.guildId || !channel.permissionsFor(me)?.has([P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.EmbedLinks])) throw new Error('Bot không có quyền gửi vào kênh ticket');
  const marker = `Phản hồi ${action.draftId}`;
  if (Number(action.attempt) > 1) {
    const messages = await channel.messages.fetch({ limit: 100 });
    const previous = messages.find(message => message.author?.id === client.user.id && !message.webhookId && message.embeds?.some(embed => embed.footer?.text === marker));
    return previous ? { outcome: 'reconciled', delivered: true, discordMessageId: previous.id } : { outcome: 'uncertain', delivered: false };
  }
  let approved;
  try { approved = await readApproved(action.draftId); }
  catch (error) { if ([403,404,409].includes(error.response?.status)) return { outcome: 'cancelled', delivered: false }; throw error; }
  if (['draftId','ticketId','guildId','channelId','actorId'].some(key => approved[key] !== action[key])) return { outcome: 'cancelled', delivered: false };
  const actor = await guild.members.fetch({ user: approved.actorId, force: true }).catch(() => null);
  if (!actor || !channel.permissionsFor(actor)?.has([P.ViewChannel, P.ReadMessageHistory])) return { outcome: 'cancelled', delivered: false };
  const message = await channel.send({
    nonce: createHash('sha256').update(action.deliveryId).digest('hex').slice(0,24), enforceNonce: true,
    embeds: [new EmbedBuilder().setColor(0x5865F2).setAuthor({ name: `Staff · ${String(approved.actorName || 'Hỗ trợ').slice(0,100)}` }).setDescription(approved.content).setFooter({ text: marker })],
    allowedMentions: { parse: [] },
  });
  return { outcome: 'sent', delivered: true, discordMessageId: message.id };
}
