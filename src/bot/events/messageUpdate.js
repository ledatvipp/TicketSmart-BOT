// ========================
// Event: messageUpdate
// Chặn hành vi lách bộ lọc bằng cách sửa tin nhắn (Edit message) thành từ ngữ toxic / link cấm
// ========================

import { getConfig } from '../utils/api.js';
import { handleChatWatchdog } from '../handlers/chatWatchdogHandler.js';
import logger from '../utils/logger.js';

export const name = 'messageUpdate';
export const once = false;

export async function execute(oldMessage, newMessage) {
  try {
    const target = newMessage?.partial ? await newMessage.fetch().catch(() => null) : newMessage;
    if (!target?.guild || target.author?.bot) return;
    if (oldMessage?.content && oldMessage.content === target.content) return;

    const config = await getConfig().catch(() => ({}));
    const cfg = config?.data || config || {};
    await handleChatWatchdog(target, cfg);
  } catch (error) {
    logger.warn('Lỗi kiểm duyệt messageUpdate:', error.message);
  }
}
