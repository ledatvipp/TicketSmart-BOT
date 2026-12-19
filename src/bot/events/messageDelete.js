import { recordNativeEvent } from '../handlers/moderation-native.js';
export const name = 'messageDelete';
export const once = false;
export async function execute(message) {
  if (!message.guild || !message.author || message.author.bot) return;
  await recordNativeEvent(message.guild, { eventId: `delete:${message.id}`, category: 'message-delete', channelId: message.channelId, userId: message.author.id, content: message.content || '[Không có bản cache]' });
}
