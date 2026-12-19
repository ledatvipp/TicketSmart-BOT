import { moderationRequest } from './moderation-client.js';
import { observeModerationMessage } from './moderation-observer.js';
import { isSelectedModerationChannel } from '../../moderation/policy.js';
import logger from '../utils/logger.js';
export async function recordNativeEvent(guild, event) {
  if (!guild || (process.env.GUILD_ID && guild.id !== process.env.GUILD_ID)) return;
  try {
    const info = await moderationRequest('get', '/configuration/bot');
    if (!info.config.enabled || !info.config.logChannelId || info.guildId !== guild.id) return;
    let content = '';
    if (event.channelId && info.config.channelIds.includes(event.channelId)) {
      const channel = await guild.channels.fetch(event.channelId, { force: true });
      if (isSelectedModerationChannel(channel, guild, info.config)) content = event.content || '';
    }
    await moderationRequest('post', '/native', { ...event, guildId: guild.id, channelId: event.channelId || info.config.logChannelId, content });
  } catch (e) { logger.warn('[Moderation] Native log lỗi:', e.message); }
}
export async function onMessageUpdate(before, after) {
  if (!after.guild || after.author?.bot) return;
  if (after.partial) { try { after = await after.fetch(); } catch { return; } }
  if (before.content === after.content) return;
  await recordNativeEvent(after.guild, { eventId: `edit:${after.id}:${after.editedTimestamp || 0}`, category: 'message-edit', channelId: after.channelId, userId: after.author.id, content: `Trước: ${before.content || '[Không có bản cache]'}\nSau: ${after.content || ''}` });
  try { const info = await moderationRequest('get', '/configuration/bot'); observeModerationMessage(after, { moderationConfig: info.config, aiAdminOnly: info.aiAdminOnly, staffRoleId: info.staffRoleId }); } catch (e) { logger.warn('[Moderation] Quan sát sửa tin lỗi:', e.message); }
}
