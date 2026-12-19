// Trích xuất thông tin client từ request một cách nhất quán và an toàn để ghi log/sự kiện bảo mật.
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;

/** Chuẩn hoá IP: bỏ tiền tố IPv4-mapped IPv6 và giới hạn độ dài. */
export function normalizeIp(value) {
  const text = String(value || '').trim().replace(CONTROL_CHARS, '');
  if (!text) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(text);
  return (mapped ? mapped[1] : text).slice(0, 64);
}

/** IP của client theo cấu hình `trust proxy` hiện tại của Express. */
export function clientIp(req) {
  return normalizeIp(req?.ip || req?.socket?.remoteAddress);
}

/** Toàn bộ địa chỉ liên quan tới request: socket thật, req.ip và chuỗi X-Forwarded-For. */
export function requestAddresses(req) {
  const addresses = new Set();
  const socketIp = normalizeIp(req?.socket?.remoteAddress);
  const expressIp = normalizeIp(req?.ip);
  if (socketIp) addresses.add(socketIp);
  if (expressIp) addresses.add(expressIp);
  const forwarded = String(req?.headers?.['x-forwarded-for'] || '');
  for (const part of forwarded.split(',').slice(0, 10)) {
    const ip = normalizeIp(part);
    if (ip) addresses.add(ip);
  }
  const realIp = normalizeIp(req?.headers?.['x-real-ip']);
  if (realIp) addresses.add(realIp);
  return [...addresses];
}

export function clientUserAgent(req) {
  const value = String(req?.headers?.['user-agent'] || '').replace(CONTROL_CHARS, '').trim();
  return value ? value.slice(0, 255) : null;
}

/** Rút gọn User-Agent thành "Trình duyệt · Hệ điều hành" để hiển thị cho người dùng. */
export function describeUserAgent(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return 'Thiết bị không xác định';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\/|Opera/.test(ua) ? 'Opera'
      : /Firefox\//.test(ua) ? 'Firefox'
        : /Chrome\//.test(ua) ? 'Chrome'
          : /Safari\//.test(ua) ? 'Safari'
            : /curl|axios|node|python|okhttp/i.test(ua) ? 'Script/CLI'
              : 'Trình duyệt khác';
  const system = /Windows/.test(ua) ? 'Windows'
    : /Android/.test(ua) ? 'Android'
      : /iPhone|iPad|iOS/.test(ua) ? 'iOS'
        : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
          : /Linux/.test(ua) ? 'Linux'
            : 'OS khác';
  return `${browser} · ${system}`;
}
