// Đánh giá "sức khoẻ bảo mật" của cấu hình triển khai. Hàm thuần (nhận env) nên test được,
// và tuyệt đối không trả về giá trị secret — chỉ trạng thái đạt/cảnh báo/lỗi cùng hướng dẫn khắc phục.
import { parseAllowedIps } from '../api/middleware/botAuth.js';
import { isHostCheckEnabled } from '../api/middleware/security.js';

export const CHECK_STATUS = Object.freeze({ PASS: 'pass', WARN: 'warn', FAIL: 'fail' });
const WEIGHT = { pass: 1, warn: 0.5, fail: 0 };

const truthy = (value) => String(value ?? '').trim().toLowerCase() === 'true';
const weakSecret = (value) => String(value || '').length < 32 || /changeme|example|your_|placeholder|secret123|password/i.test(String(value));

function check(id, title, status, detail, fix = null) {
  return { id, title, status, detail, fix };
}

function webOrigins(env) {
  return String(env.WEB_ORIGIN || '').split(',').map((item) => item.trim()).filter(Boolean);
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ secureRequest?: boolean }} context secureRequest: request hiện tại đi qua HTTPS (trực tiếp hoặc qua proxy tin cậy).
 */
export function evaluateSecurityPosture(env = process.env, { secureRequest = false } = {}) {
  const production = env.NODE_ENV === 'production';
  const origins = webOrigins(env);
  const checks = [];

  checks.push(secureRequest
    ? check('https', 'Kết nối HTTPS', 'pass', 'Dashboard đang được truy cập qua HTTPS.')
    : check('https', 'Kết nối HTTPS', 'fail',
      'Dashboard đang chạy qua HTTP thuần: mật khẩu, access token có thể bị nghe lén trên đường truyền.',
      'Đặt reverse proxy HTTPS (Caddy/Nginx/Cloudflare), rồi đặt WEB_ORIGIN/PUBLIC_BASE_URL dạng https:// và TRUST_PROXY=1.'));

  checks.push(env.TRUST_PROXY
    ? check('trust_proxy', 'Cấu hình proxy tin cậy', 'pass', 'TRUST_PROXY đã được khai báo nên IP client được xác định đúng.')
    : check('trust_proxy', 'Cấu hình proxy tin cậy', secureRequest ? 'warn' : 'pass',
      secureRequest
        ? 'Chưa đặt TRUST_PROXY: nếu đứng sau proxy, mọi request sẽ có cùng IP và giới hạn tốc độ không chính xác.'
        : 'Không dùng proxy: IP được lấy trực tiếp từ kết nối.',
      secureRequest ? 'Đặt TRUST_PROXY=1 (số proxy đứng trước API).' : null));

  const secureCookie = env.COOKIE_SECURE !== undefined ? truthy(env.COOKIE_SECURE) : production;
  checks.push(secureCookie
    ? check('cookie_secure', 'Cookie Secure + __Host-', 'pass', 'Refresh cookie chỉ gửi qua HTTPS.')
    : check('cookie_secure', 'Cookie Secure + __Host-', 'warn',
      'Refresh cookie chưa bật cờ Secure.', 'Khi đã có HTTPS đặt COOKIE_SECURE=true (hoặc NODE_ENV=production).'));

  checks.push(production
    ? check('node_env', 'Chế độ production', 'pass', 'NODE_ENV=production.')
    : check('node_env', 'Chế độ production', 'warn', 'NODE_ENV chưa là production nên một số ràng buộc nghiêm ngặt chưa bật.', 'Đặt NODE_ENV=production sau khi có HTTPS.'));

  if (!origins.length || origins.includes('*')) {
    checks.push(check('web_origin', 'Allowlist origin (CORS)', 'fail', 'WEB_ORIGIN trống hoặc chứa * — mọi website có thể gọi API.', 'Liệt kê chính xác origin dashboard trong WEB_ORIGIN.'));
  } else {
    checks.push(check('web_origin', 'Allowlist origin (CORS)', 'pass', `Đã giới hạn ${origins.length} origin.`));
  }

  checks.push(isHostCheckEnabled(env)
    ? check('host_check', 'Kiểm tra Host header', 'pass', 'Request có Host lạ bị từ chối (chống DNS rebinding/host spoofing).')
    : check('host_check', 'Kiểm tra Host header', 'warn', 'Chưa kiểm tra Host header.', 'Đặt WEB_ORIGIN cụ thể hoặc HOST_CHECK=true.'));

  const { configured, invalid } = parseAllowedIps(env.BOT_API_ALLOWED_IPS);
  if (invalid.length) {
    checks.push(check('bot_ip', 'Giới hạn IP của bot', 'fail', `BOT_API_ALLOWED_IPS có mục không hợp lệ (${invalid.length}).`, 'Sửa danh sách IP/CIDR cách nhau bởi dấu phẩy.'));
  } else if (configured) {
    checks.push(check('bot_ip', 'Giới hạn IP của bot', 'pass', 'BOT_API_SECRET chỉ dùng được từ IP nằm trong allowlist.'));
  } else {
    checks.push(check('bot_ip', 'Giới hạn IP của bot', 'warn',
      'BOT_API_SECRET dùng được từ mọi IP: nếu lộ secret, kẻ tấn công điều khiển được API.',
      'Đặt BOT_API_ALLOWED_IPS=127.0.0.1,::1 nếu bot chạy cùng máy với API.'));
  }

  const jwtWeak = weakSecret(env.JWT_SECRET);
  const botWeak = env.BOT_API_SECRET ? weakSecret(env.BOT_API_SECRET) : false;
  const same = env.JWT_SECRET && env.JWT_SECRET === env.BOT_API_SECRET;
  if (!env.BOT_API_SECRET) {
    checks.push(check('secrets', 'Độ mạnh secret', jwtWeak ? 'fail' : 'warn', 'Chưa đặt BOT_API_SECRET nên bot chưa thể xác thực với API.', 'Tạo chuỗi ngẫu nhiên ≥ 32 ký tự.'));
  } else if (jwtWeak || botWeak || same) {
    checks.push(check('secrets', 'Độ mạnh secret', 'fail', 'JWT_SECRET/BOT_API_SECRET yếu hoặc trùng nhau.', 'Dùng hai chuỗi ngẫu nhiên khác nhau, ≥ 32 ký tự (openssl rand -hex 32).'));
  } else {
    checks.push(check('secrets', 'Độ mạnh secret', 'pass', 'JWT_SECRET và BOT_API_SECRET đủ dài và khác nhau.'));
  }

  checks.push(truthy(env.LOCAL_LOGIN_ENABLED)
    ? check('local_login', 'Đăng nhập bằng mật khẩu nội bộ', 'warn', 'Đăng nhập mật khẩu đang bật: dễ bị dò mật khẩu hơn Discord OAuth.', 'Tắt LOCAL_LOGIN_ENABLED khi không cần, hoặc dùng mật khẩu rất mạnh (đã có khoá tạm thời sau nhiều lần sai).')
    : check('local_login', 'Đăng nhập bằng mật khẩu nội bộ', 'pass', 'Chỉ cho phép đăng nhập Discord OAuth.'));

  const legacy = ['ALLOW_LEGACY_PLAINTEXT_REFRESH', 'ALLOW_LEGACY_BODY_REFRESH', 'ALLOW_INSECURE_BOT_API'].filter((name) => truthy(env[name]));
  checks.push(legacy.length
    ? check('legacy', 'Cờ tương thích cũ', 'fail', `Đang bật cờ không an toàn: ${legacy.join(', ')}.`, 'Xoá các biến này khỏi .env.')
    : check('legacy', 'Cờ tương thích cũ', 'pass', 'Không bật cờ tương thích kém an toàn.'));

  checks.push(env.WEBHOOK_ENCRYPTION_KEY
    ? check('encryption_key', 'Khoá mã hoá dữ liệu nhạy cảm', 'pass', 'WEBHOOK_ENCRYPTION_KEY đã được đặt (mã hoá secret webhook/AI provider).')
    : check('encryption_key', 'Khoá mã hoá dữ liệu nhạy cảm', 'warn', 'Chưa có WEBHOOK_ENCRYPTION_KEY.', 'Tạo 32 byte ngẫu nhiên dạng hex (64 ký tự).'));

  const score = Math.round((checks.reduce((sum, item) => sum + WEIGHT[item.status], 0) / checks.length) * 100);
  const counts = { pass: 0, warn: 0, fail: 0 };
  for (const item of checks) counts[item.status] += 1;
  const grade = score >= 90 && counts.fail === 0 ? 'A' : score >= 75 ? 'B' : score >= 55 ? 'C' : 'D';
  return { score, grade, counts, checks };
}
