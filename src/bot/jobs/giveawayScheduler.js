import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';

let giveawayInterval = null;
let isTicking = false;

export async function runGiveawaySchedulerTick() {
  try {
    const resp = await apiClient.post('/api/community/giveaways/tick-due', {}).catch(() => null);
    const drawnCount = resp?.data?.drawnCount || 0;
    if (drawnCount > 0) {
      logger.info(`[GiveawayScheduler] Đã tự động quay thưởng và công bố ${drawnCount} sự kiện Giveaway đến hạn!`);
    }
  } catch (err) {
    logger.warn('[GiveawayScheduler] Lỗi kiểm tra Giveaway đến hạn:', err.message);
  }
}

export function startGiveawayScheduler(intervalMs = 15_000) {
  if (giveawayInterval) {
    clearInterval(giveawayInterval);
  }

  logger.info(`Giveaway Scheduler đã khởi động (${intervalMs / 1000}s/tick)`);

  giveawayInterval = setInterval(async () => {
    if (isTicking) return;
    isTicking = true;
    try {
      await runGiveawaySchedulerTick();
    } finally {
      isTicking = false;
    }
  }, intervalMs);

  return giveawayInterval;
}

export function stopGiveawayScheduler() {
  if (giveawayInterval) {
    clearInterval(giveawayInterval);
    giveawayInterval = null;
    logger.info('Giveaway Scheduler đã dừng.');
  }
}
