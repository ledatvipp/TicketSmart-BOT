// Chặn dò bot secret: request mang X-Bot-Secret sai (hoặc đúng nhưng từ IP không nằm trong allowlist)
// bị từ chối ngay, ghi sự kiện bảo mật và tạm chặn IP sau nhiều lần sai liên tiếp.
// Request mang secret hợp lệ luôn được đi tiếp để bot thật không bị khoá oan khi cùng IP với kẻ tấn công.
import { botIpAllowed, botSecretMatches } from './botAuth.js';
import { clientIp } from '../../lib/clientInfo.js';
import { reportSecurityEvent } from '../../lib/securityEvents.js';

const DEFAULTS = Object.freeze({ windowMs: 10 * 60_000, maxFailures: 10, blockMs: 15 * 60_000 });

export function createBotSecretGuard({ report = reportSecurityEvent, now = Date.now, options = {} } = {}) {
  const config = {
    windowMs: options.windowMs ?? DEFAULTS.windowMs,
    maxFailures: options.maxFailures ?? (Number(process.env.BOT_AUTH_MAX_FAILURES) || DEFAULTS.maxFailures),
    blockMs: options.blockMs ?? DEFAULTS.blockMs,
  };
  const states = new Map(); // ip -> { count, resetAt, blockedUntil }
  let lastSweep = 0;

  function sweep(current) {
    if (current - lastSweep < config.windowMs) return;
    lastSweep = current;
    for (const [ip, state] of states) {
      if (state.resetAt <= current && state.blockedUntil <= current) states.delete(ip);
    }
  }

  function middleware(req, res, next) {
    // Chỉ quan tâm request tự nhận là bot; người dùng dashboard không bao giờ gửi header này.
    if (req.headers['x-bot-secret'] === undefined) return next();

    const current = now();
    sweep(current);
    const ip = clientIp(req) || 'unknown';
    if (botSecretMatches(req) && botIpAllowed(req)) return next();

    const untrustedIp = botSecretMatches(req);
    let state = states.get(ip);
    if (!state || (state.resetAt <= current && state.blockedUntil <= current)) {
      state = { count: 0, resetAt: current + config.windowMs, blockedUntil: 0 };
      states.set(ip, state);
    }

    if (state.blockedUntil > current) {
      res.setHeader('Retry-After', Math.ceil((state.blockedUntil - current) / 1000));
      return res.status(429).json({ success: false, message: 'Quá nhiều lần xác thực bot thất bại', code: 'BOT_AUTH_BLOCKED' });
    }

    state.count += 1;
    if (untrustedIp) {
      // Secret ĐÚNG nhưng từ nơi lạ => nhiều khả năng secret đã bị lộ. Luôn báo động, không chờ đủ ngưỡng.
      report({ type: 'bot_auth.untrusted_ip', req, metadata: { addresses: String(req.headers['x-forwarded-for'] || '').slice(0, 120) } });
    } else {
      report({ type: 'bot_auth.failed', req });
    }
    if (state.count >= config.maxFailures) {
      state.blockedUntil = current + config.blockMs;
      report({ type: 'bot_auth.blocked', req, metadata: { failures: state.count, blockMinutes: Math.round(config.blockMs / 60_000) } });
    }
    return res.status(401).json({ success: false, message: 'Bot secret không hợp lệ', code: 'BOT_SECRET_INVALID' });
  }

  middleware.reset = () => states.clear();
  return middleware;
}

export const botSecretGuard = createBotSecretGuard();
