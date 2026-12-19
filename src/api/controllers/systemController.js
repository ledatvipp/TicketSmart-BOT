import { collectSystemSnapshot, getMetricsHistory, recordBotHeartbeat } from '../../lib/systemMetrics.js';
import { collectSafeTelemetry } from '../../lib/safeTelemetry.js';
import { prisma } from '../../lib/db.js';

export async function getSystemStatus(_req, res, next) {
  try {
    res.json({ success: true, data: { snapshot: await collectSystemSnapshot(), history: getMetricsHistory() } });
  } catch (error) { next(error); }
}

export async function getSystemTelemetry(_req, res, next) {
  try {
    const telemetry = await collectSafeTelemetry({ db: prisma });
    res.json(telemetry);
  } catch (error) { next(error); }
}

/** Bot gọi định kỳ (X-Bot-Secret) để API biết bot còn sống. */
export function postBotHeartbeat(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  recordBotHeartbeat(body);
  res.json({ success: true });
}
