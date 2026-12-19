import { evaluateSecurityPosture } from '../../lib/securityPosture.js';
import { listSecurityEvents, securitySummary, recordSecurityEvent, SECURITY_EVENT_CATALOG } from '../../lib/securityEvents.js';
import { listActiveSessions, revokeSession } from '../security/sessions.js';
import { prisma } from '../../lib/db.js';
import { cleanInteger, cleanString } from '../security/validation.js';

const RANGE_HOURS = { '1h': 1, '24h': 24, '7d': 168, '30d': 720 };

// req.secure đã tôn trọng cấu hình trust proxy của Express nên không tự tin vào X-Forwarded-Proto.
const isSecureRequest = (req) => Boolean(req.secure);

export async function getSecurityOverview(req, res, next) {
  try {
    const [summary, activeSessions] = await Promise.all([
      securitySummary(),
      prisma.refreshToken.count({ where: { revokedAt: null, expiresAt: { gt: new Date() } } }),
    ]);
    res.json({
      success: true,
      data: {
        posture: evaluateSecurityPosture(process.env, { secureRequest: isSecureRequest(req) }),
        summary,
        activeSessions,
        eventTypes: Object.entries(SECURITY_EVENT_CATALOG).map(([type, meta]) => ({ type, label: meta.label, severity: meta.severity })),
      },
    });
  } catch (error) { next(error); }
}

export async function getSecurityEvents(req, res, next) {
  try {
    const range = RANGE_HOURS[req.query.range];
    const data = await listSecurityEvents({
      limit: cleanInteger(req.query.limit, { min: 1, max: 200, fallback: 50 }),
      offset: cleanInteger(req.query.offset, { min: 0, max: 100_000, fallback: 0 }),
      severity: req.query.severity ? cleanString(req.query.severity, { min: 1, max: 20, allowEmpty: false }) : null,
      type: req.query.type ? cleanString(req.query.type, { min: 1, max: 60, allowEmpty: false }) : null,
      ip: req.query.ip ? cleanString(req.query.ip, { min: 1, max: 64, allowEmpty: false }) : null,
      since: range ? new Date(Date.now() - range * 3_600_000) : null,
    });
    res.json({ success: true, data });
  } catch (error) { next(error); }
}

export async function getAllSessions(req, res, next) {
  try {
    res.json({ success: true, data: await listActiveSessions({ currentId: req.query.current ? String(req.query.current).slice(0, 64) : null }) });
  } catch (error) { next(error); }
}

export async function revokeAnySession(req, res, next) {
  try {
    const revoked = await revokeSession(req.params.id);
    if (!revoked) return res.status(404).json({ success: false, message: 'Không tìm thấy phiên đăng nhập' });
    void recordSecurityEvent({
      type: 'session.revoked', req, actorId: req.user.discordId, actorName: req.user.username,
      metadata: { by: 'admin', targetDiscordId: revoked.discordId },
    });
    res.json({ success: true });
  } catch (error) { next(error); }
}
