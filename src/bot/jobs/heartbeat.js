// ========================
// Heartbeat Job
// Báo trạng thái bot về API mỗi 30s để dashboard hiển thị online/offline, ping, số guild.
// ========================

import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import { APP_VERSION } from '../../lib/version.js';

const HEARTBEAT_INTERVAL_MS = 30_000;
let heartbeatTimer = null;
let lastFailureLogged = 0;

export async function sendHeartbeat(client) {
  if (!client?.isReady?.()) return false;
  try {
    await apiClient.post('/api/system/heartbeat', {
      guilds: client.guilds.cache.size,
      users: client.guilds.cache.reduce((total, guild) => total + (guild.memberCount || 0), 0),
      pingMs: Math.max(0, Math.round(client.ws.ping)),
      uptimeSeconds: Math.round(process.uptime()),
      rssBytes: process.memoryUsage().rss,
      commands: client.commands?.size || 0,
      version: APP_VERSION,
    }, { timeout: 5000 });
    return true;
  } catch (error) {
    // Chỉ log tối đa 1 lần/5 phút để API tạm dừng không làm đầy log.
    if (Date.now() - lastFailureLogged > 5 * 60_000) {
      lastFailureLogged = Date.now();
      logger.warn('Không gửi được heartbeat tới API:', error.message);
    }
    return false;
  }
}

export function startHeartbeat(client) {
  if (heartbeatTimer) return;
  void sendHeartbeat(client);
  heartbeatTimer = setInterval(() => { void sendHeartbeat(client); }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();
}

export function stopHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}
