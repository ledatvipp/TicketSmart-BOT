export const DEFAULT_AI_CHAT_CONFIG = Object.freeze({ enabled: false, channelIds: [], style: 'friendly', customPrompt: '', cooldownSeconds: 30, maxContextMessages: 6, ttlMinutes: 15, maxAnswerChars: 1800 });
export const DEFAULT_CONVERSATION_LEARNING_CONFIG = Object.freeze({ enabled: false, channelIds: [], helperRoleIds: [], idleSeconds: 30, maxMessages: 50 });

function object(value) {
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { throw new Error('Cấu hình phải là JSON hợp lệ'); } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Cấu hình phải là object');
  return value;
}
export function supportIds(value) {
  return [...new Set((Array.isArray(value) ? value : String(value || '').split(',')).map(String).map(x => x.trim()).filter(x => /^\d{15,22}$/.test(x)))].slice(0, 100);
}
function integer(value, fallback, min, max) { return Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Math.floor(Number(value)))) : fallback; }
export function normalizeAiChatConfig(value = {}) {
  const row = object(value);
  return { enabled: row.enabled === true, channelIds: supportIds(row.channelIds), style: ['friendly', 'concise', 'playful'].includes(row.style) ? row.style : 'friendly', customPrompt: String(row.customPrompt || '').slice(0, 4000), cooldownSeconds: integer(row.cooldownSeconds, 30, 5, 300), maxContextMessages: integer(row.maxContextMessages, 6, 2, 12), ttlMinutes: integer(row.ttlMinutes, 15, 2, 60), maxAnswerChars: integer(row.maxAnswerChars, 1800, 100, 1800) };
}
export function normalizeConversationLearningConfig(value = {}) {
  const row = object(value);
  return { enabled: row.enabled === true, channelIds: supportIds(row.channelIds), helperRoleIds: supportIds(row.helperRoleIds), idleSeconds: integer(row.idleSeconds, 30, 10, 300), maxMessages: integer(row.maxMessages, 50, 5, 50) };
}
export function isSelectedPublicChannel(message, channelIds) {
  if (!message.guild || message.author?.bot || message.webhookId || !supportIds(channelIds).includes(message.channelId)) return false;
  const channel = message.channel;
  if (!channel || channel.type === 12 || /-\d{4}$/.test(channel.name || '')) return false;
  const parent = channel.isThread?.() ? channel.parent : channel;
  return Boolean(parent?.permissionsFor?.(message.guild.roles.everyone)?.has(['ViewChannel', 'ReadMessageHistory']));
}

// Bot access authorizes explicitly selected member channels. Source visibility
// is evaluated separately against @everyone when collecting review candidates.
export function isSelectedMemberChannel(message, channelIds, bot = message.guild?.members?.me) {
  if (!message.guild || message.author?.bot || message.webhookId || !supportIds(channelIds).includes(message.channelId)) return false;
  const channel = message.channel;
  if (!channel || channel.type === 12 || /-\d{4}$/.test(channel.name || '')) return false;
  const parent = channel.isThread?.() ? channel.parent : channel;
  return Boolean(bot && parent?.permissionsFor?.(bot)?.has(['ViewChannel', 'ReadMessageHistory']));
}

export const isSelectedLearningChannel = isSelectedMemberChannel;

/**
 * Đồng bộ thêm kênh mục tiêu vào cấu hình JSON nếu đã cấu hình kênh chị em cùng nhóm.
 */
export function syncChannelWithSibling(value, targetChannelId, siblingChannelIds = ['1493617706010935457', '1412018905399951431']) {
  const row = object(value || {});
  const current = supportIds(row.channelIds);
  const siblings = supportIds(siblingChannelIds);
  if (!siblings.some((id) => current.includes(id)) || current.includes(targetChannelId)) {
    return null;
  }
  return { ...row, channelIds: [...current, targetChannelId].slice(0, 100) };
}
