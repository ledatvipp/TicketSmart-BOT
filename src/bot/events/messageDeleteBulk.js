import { recordNativeEvent } from '../handlers/moderation-native.js';
export const name = 'messageDeleteBulk';
export const once = false;
export async function execute(messages) {
  // Same message event identity deduplicates overlapping single/bulk events.
  for (const message of messages.values()) if (message.guild && message.author && !message.author.bot) await recordNativeEvent(message.guild, { eventId: `delete:${message.id}`, category: 'message-delete', channelId: message.channelId, userId: message.author.id, content: message.content || '[Không có bản cache]' });
}
