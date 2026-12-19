import crypto from 'crypto';
import net from 'net';
import { cleanBoolean, cleanDiscordId, cleanString } from '../security/validation.js';
import { requestAddresses } from '../../lib/clientInfo.js';

export function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Parse BOT_API_ALLOWED_IPS (CSV: IP, CIDR hoặc "localhost"). Trả về BlockList + danh sách token sai
 * để env.js có thể từ chối cấu hình lỗi ngay khi khởi động.
 */
export function parseAllowedIps(raw) {
  const list = new net.BlockList();
  const invalid = [];
  const tokens = String(raw || '').split(',').map((item) => item.trim()).filter(Boolean);
  for (const token of tokens) {
    if (token.toLowerCase() === 'localhost') {
      list.addAddress('127.0.0.1', 'ipv4');
      list.addAddress('::1', 'ipv6');
      continue;
    }
    const [address, prefixText] = token.split('/');
    const family = net.isIPv4(address) ? 'ipv4' : net.isIPv6(address) ? 'ipv6' : null;
    if (!family) { invalid.push(token); continue; }
    if (prefixText === undefined) { list.addAddress(address, family); continue; }
    const prefix = Number(prefixText);
    const max = family === 'ipv4' ? 32 : 128;
    if (!/^\d{1,3}$/.test(prefixText) || prefix < 0 || prefix > max) { invalid.push(token); continue; }
    list.addSubnet(address, prefix, family);
  }
  return { list, invalid, configured: tokens.length > 0 };
}

let cachedRaw = null;
let cachedAllow = null;
function allowedIps() {
  const raw = String(process.env.BOT_API_ALLOWED_IPS || '').trim();
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedAllow = parseAllowedIps(raw);
  }
  return cachedAllow;
}

/** Cho phép khi chưa cấu hình allowlist (tương thích ngược). Khi đã cấu hình: MỌI địa chỉ liên quan phải nằm trong danh sách. */
export function botIpAllowed(req) {
  const { list, configured } = allowedIps();
  if (!configured) return true;
  const addresses = requestAddresses(req);
  if (addresses.length === 0) return false;
  // Kiểm tra cả socket thật lẫn X-Forwarded-For: kẻ tấn công đi qua reverse proxy cùng máy
  // (nguồn 127.0.0.1) vẫn bị chặn vì IP thật của họ nằm trong chuỗi forwarded.
  return addresses.every((address) => {
    const family = net.isIPv6(address) ? 'ipv6' : net.isIPv4(address) ? 'ipv4' : null;
    return family ? list.check(address, family) : false;
  });
}

export function botSecretMatches(req) {
  const secret = process.env.BOT_API_SECRET;
  return Boolean(secret && safeEqual(req.headers['x-bot-secret'], secret));
}

export function isValidBotRequest(req) {
  return botSecretMatches(req) && botIpAllowed(req);
}

export function botIdentity() {
  return {
    discordId: 'bot',
    username: 'Discord Bot',
    role: 'BOT',
    permissions: { '*': true },
    allowedOptions: [],
    allOptions: true,
    authKind: 'bot',
    claimedAdmin: false,
  };
}

/** X-Bot-Actor is trusted only after BOT_API_SECRET has been verified. */
export function parseBotActor(req) {
  const fallback = botIdentity();
  const raw = req.headers['x-bot-actor'];
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(String(raw));
    return {
      ...fallback,
      discordId: cleanDiscordId(parsed?.discordId, 'Bot actor ID'),
      username: cleanString(parsed?.username, { min: 1, max: 100, allowEmpty: false }),
      claimedAdmin: cleanBoolean(parsed?.isAdmin, false),
    };
  } catch {
    return fallback;
  }
}

// Chỉ fail-open trong development khi opt-in rõ ràng.
export function requireBotSecret(req, res, next) {
  const secret = process.env.BOT_API_SECRET;
  const allowInsecureDev = process.env.NODE_ENV === 'development' && process.env.ALLOW_INSECURE_BOT_API === 'true';

  if (!secret) {
    if (allowInsecureDev) {
      if (!globalThis.__warnedBotSecret) {
        console.warn('⚠️ BOT_API_SECRET chưa set; internal API đang mở vì ALLOW_INSECURE_BOT_API=true.');
        globalThis.__warnedBotSecret = true;
      }
      req.authKind = 'bot';
      req.user = parseBotActor(req);
      return next();
    }
    return res.status(503).json({ success: false, message: 'Internal API chưa được cấu hình an toàn' });
  }

  if (!isValidBotRequest(req)) {
    return res.status(401).json({ success: false, message: 'Bot secret không hợp lệ' });
  }
  req.authKind = 'bot';
  req.user = parseBotActor(req);
  next();
}
