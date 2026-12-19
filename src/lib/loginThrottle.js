// Chống brute-force đăng nhập bền vững (sống sót qua restart, dùng chung giữa các worker).
// Chỉ đếm lần THẤT BẠI. Ba bucket độc lập:
//   - tài khoản + IP : chặn đoán mật khẩu từ một nguồn
//   - IP             : chặn một nguồn quét nhiều tài khoản
//   - tài khoản      : chặn tấn công phân tán nhắm một tài khoản (giới hạn cao để tránh bị khoá oan)
// Khoá bucket là HMAC nên dump DB không lộ tên tài khoản/IP.
import crypto from 'crypto';
import { prisma } from './db.js';

export const LOGIN_WINDOW_SECONDS = 15 * 60;
export const LOGIN_LIMITS = Object.freeze({ accountSource: 5, source: 40, account: 20 });

export function normalizeAccountKey(username) {
  return String(username || '')
    .trim()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .slice(0, 64);
}

function bucketKey(scope) {
  const secret = process.env.JWT_SECRET || 'login-throttle';
  return crypto.createHmac('sha256', secret).update(JSON.stringify(scope)).digest('hex');
}

export function buildLoginBuckets(username, ip) {
  const account = normalizeAccountKey(username);
  const source = String(ip || 'unknown').slice(0, 64);
  return [
    { name: 'accountSource', key: bucketKey(['account-source', account, source]), limit: LOGIN_LIMITS.accountSource },
    { name: 'source', key: bucketKey(['source', source]), limit: LOGIN_LIMITS.source },
    { name: 'account', key: bucketKey(['account', account]), limit: LOGIN_LIMITS.account },
  ];
}

const nowSeconds = (now) => Math.floor(now / 1000);

/** Trả về số giây còn bị khoá, hoặc 0 nếu được phép thử. Không tăng bộ đếm. */
export async function getLoginRetryAfter(username, ip, now = Date.now()) {
  const buckets = buildLoginBuckets(username, ip);
  const rows = await prisma.loginThrottle.findMany({ where: { bucketKey: { in: buckets.map((bucket) => bucket.key) } } });
  const current = nowSeconds(now);
  let retryAfter = 0;
  for (const row of rows) {
    const bucket = buckets.find((item) => item.key === row.bucketKey);
    if (bucket && row.expiresAt > current && row.attempts >= bucket.limit) {
      retryAfter = Math.max(retryAfter, row.expiresAt - current);
    }
  }
  return retryAfter;
}

/**
 * Ghi nhận một lần đăng nhập thất bại (tăng nguyên tử bằng SQL). Cửa sổ cố định: khi bucket đã đầy,
 * các lần thử tiếp theo bị chặn ở getLoginRetryAfter nên không thể kéo dài thời gian khoá vô hạn.
 * @returns {Promise<{ locked: boolean, retryAfter: number }>}
 */
export async function registerLoginFailure(username, ip, now = Date.now()) {
  const buckets = buildLoginBuckets(username, ip);
  const current = nowSeconds(now);
  const expiresAt = current + LOGIN_WINDOW_SECONDS;
  await prisma.$transaction(buckets.map(({ key }) => prisma.$executeRaw`
    INSERT INTO "LoginThrottle" ("bucketKey", "attempts", "expiresAt")
    VALUES (${key}, 1, ${expiresAt})
    ON CONFLICT("bucketKey") DO UPDATE SET
      "attempts" = CASE WHEN "expiresAt" <= ${current} THEN 1 ELSE MIN("attempts" + 1, 100000) END,
      "expiresAt" = CASE WHEN "expiresAt" <= ${current} THEN ${expiresAt} ELSE "expiresAt" END
  `));
  const retryAfter = await getLoginRetryAfter(username, ip, now);
  return { locked: retryAfter > 0, retryAfter };
}

/** Đăng nhập thành công: xoá bucket tài khoản (không xoá bucket IP để không rửa lịch sử quét). */
export async function clearLoginFailures(username, ip) {
  const [accountSource, , account] = buildLoginBuckets(username, ip);
  await prisma.loginThrottle.deleteMany({ where: { bucketKey: { in: [accountSource.key, account.key] } } });
}

export async function purgeLoginThrottle(now = Date.now()) {
  const result = await prisma.loginThrottle.deleteMany({ where: { expiresAt: { lte: nowSeconds(now) } } });
  return result.count;
}
