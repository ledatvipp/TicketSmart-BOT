import crypto from 'crypto';
import { isValidBotRequest } from './botAuth.js';
import { reportSecurityEvent } from '../../lib/securityEvents.js';

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

function originToWebSocket(origin) {
  try {
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`;
  } catch {
    return null;
  }
}

function configuredOrigins(env = process.env) {
  return [env.WEB_ORIGIN, env.PUBLIC_BASE_URL]
    .flatMap((value) => String(value || '').split(','))
    .map((value) => value.trim().replace(/\/$/, ''))
    .filter((value) => value && value !== '*');
}

/**
 * CSP chạy ở MỌI môi trường (trước đây chỉ production nên deploy HTTP/NODE_ENV khác không có CSP).
 * connect-src liệt kê rõ ws/wss của origin được cấu hình thay vì cho phép mọi `ws:`/`wss:`.
 */
export function buildContentSecurityPolicy({ env = process.env, upgradeInsecure = false } = {}) {
  const websocketOrigins = [...new Set(configuredOrigins(env).map(originToWebSocket).filter(Boolean))];
  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self' https://discord.com",
    "script-src 'self'",
    // Google Fonts: index.html nạp Inter + Material Symbols từ fonts.googleapis.com / fonts.gstatic.com.
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' https: data: blob:",
    "font-src 'self' data: https://fonts.gstatic.com",
    `connect-src ${["'self'", ...websocketOrigins].join(' ')}`,
    "media-src 'self' https: blob:",
    "manifest-src 'self'",
    "worker-src 'self' blob:",
  ];
  if (upgradeInsecure) directives.push('upgrade-insecure-requests');
  return directives.join('; ');
}

export function requestContext(req, res, next) {
  const incoming = String(req.headers['x-request-id'] || '').trim();
  req.requestId = /^[A-Za-z0-9._:-]{8,128}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
}

/** Kết nối an toàn thật sự (qua proxy tin cậy) hoặc production được cấu hình HTTPS. */
function isSecureTransport(req) {
  return req.secure === true || process.env.NODE_ENV === 'production';
}

export function securityHeaders(req, res, next) {
  const secure = isSecureTransport(req);
  res.setHeader('Content-Security-Policy', buildContentSecurityPolicy({ upgradeInsecure: secure }));
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  if (secure) {
    // COOP/OAC/HSTS chỉ có ý nghĩa (và chỉ được trình duyệt chấp nhận) trên origin đáng tin cậy.
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Origin-Agent-Cluster', '?1');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

/** Mọi API trả dữ liệu theo phiên đăng nhập, không để trình duyệt/proxy cache lại. */
export function noStoreApi(req, res, next) {
  if (req.path.startsWith('/api') || req.originalUrl.startsWith('/api')) res.setHeader('Cache-Control', 'no-store');
  next();
}

export function createOriginGuard(allowedOrigins, { report = reportSecurityEvent } = {}) {
  const allowed = new Set(allowedOrigins.filter((value) => value !== '*'));
  return (req, res, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    // Bot/server-to-server không gửi Origin. Browser request có Origin phải đúng allowlist.
    const origin = req.headers.origin;
    if (!origin) return next();
    if (allowedOrigins.includes('*') || allowed.has(origin)) return next();
    report({ type: 'origin.blocked', req, metadata: { origin: String(origin).slice(0, 200) } });
    return res.status(403).json({ success: false, message: 'Origin không được phép', code: 'ORIGIN_FORBIDDEN' });
  };
}

function hostnameOf(value) {
  try { return new URL(`http://${String(value).trim()}`).hostname.toLowerCase(); } catch { return null; }
}

function hostnameFromUrl(value) {
  try { return new URL(String(value).trim()).hostname.toLowerCase(); } catch { return null; }
}

/** Tập hostname hợp lệ: WEB_ORIGIN, PUBLIC_BASE_URL, API_URL, ALLOWED_HOSTS và loopback. */
export function buildAllowedHosts(env = process.env) {
  const hosts = new Set(LOOPBACK_HOSTS);
  for (const origin of configuredOrigins(env)) {
    const host = hostnameFromUrl(origin);
    if (host) hosts.add(host);
  }
  const apiHost = hostnameFromUrl(env.API_URL);
  if (apiHost) hosts.add(apiHost);
  const redirectHost = hostnameFromUrl(env.DISCORD_REDIRECT_URI);
  if (redirectHost) hosts.add(redirectHost);
  for (const entry of String(env.ALLOWED_HOSTS || '').split(',')) {
    const host = hostnameOf(entry) || null;
    if (host) hosts.add(host);
  }
  return hosts;
}

/** Bật khi HOST_CHECK=true, hoặc khi đã khai báo WEB_ORIGIN cụ thể / production (trừ khi HOST_CHECK=false). */
export function isHostCheckEnabled(env = process.env) {
  const flag = String(env.HOST_CHECK || '').trim().toLowerCase();
  if (flag === 'false') return false;
  if (flag === 'true') return true;
  const origins = String(env.WEB_ORIGIN || '').split(',').map((item) => item.trim()).filter(Boolean);
  if (origins.includes('*')) return false;
  return origins.length > 0 || env.NODE_ENV === 'production';
}

/**
 * Chặn Host header giả (cache poisoning, link reset giả mạo, DNS rebinding vào API nội bộ).
 * Bot hợp lệ được miễn vì có thể gọi API bằng alias nội bộ (docker service name, ...).
 */
export function createHostGuard({ env = process.env, report = reportSecurityEvent } = {}) {
  const enabled = isHostCheckEnabled(env);
  const hosts = buildAllowedHosts(env);
  const middleware = (req, res, next) => {
    if (!enabled) return next();
    const host = hostnameOf(req.headers.host);
    if (host && hosts.has(host)) return next();
    if (isValidBotRequest(req)) return next();
    report({ type: 'host.blocked', req, metadata: { host: String(req.headers.host || '').slice(0, 120) } });
    if (req.path.startsWith('/api')) {
      return res.status(421).json({ success: false, message: 'Host không hợp lệ', code: 'HOST_FORBIDDEN' });
    }
    return res.status(421).type('text/plain').send('Misdirected Request');
  };
  middleware.enabled = enabled;
  middleware.hosts = hosts;
  return middleware;
}

export function configureTrustProxy(app) {
  const raw = String(process.env.TRUST_PROXY || '').trim();
  if (!raw || raw === '0' || raw.toLowerCase() === 'false') return;
  if (/^\d+$/.test(raw)) app.set('trust proxy', Number(raw));
  else app.set('trust proxy', raw.split(',').map((item) => item.trim()).filter(Boolean));
}

export function apiErrorHandler(err, req, res, _next) {
  const status = Number(err?.statusCode || err?.status || (err?.type === 'entity.too.large' ? 413 : 500));
  const isClientError = status >= 400 && status < 500;
  if (!isClientError) {
    console.error(`[ERROR ${req.requestId || '-'}]`, err);
  }
  const message = status === 413
    ? 'Dữ liệu gửi lên quá lớn'
    : (isClientError ? (err.message || 'Request không hợp lệ') : 'Lỗi server nội bộ');
  res.status(status).json({
    success: false,
    message,
    code: err?.code || (status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INTERNAL_ERROR'),
    requestId: req.requestId,
  });
}
