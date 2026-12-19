import crypto from 'crypto';
import { promisify } from 'util';

const scrypt = promisify(crypto.scrypt);
const KEY_LENGTH = 64;
const FORMAT = 'scrypt-v1';

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derivedKey = await scrypt(String(password), salt, KEY_LENGTH);
  return `${FORMAT}$${salt.toString('base64url')}$${Buffer.from(derivedKey).toString('base64url')}`;
}

export async function verifyPassword(password, storedHash) {
  const [format, saltText, hashText] = String(storedHash || '').split('$');
  if (format !== FORMAT || !saltText || !hashText) return false;

  try {
    const expected = Buffer.from(hashText, 'base64url');
    if (expected.length !== KEY_LENGTH) return false;
    const derivedKey = Buffer.from(await scrypt(String(password), Buffer.from(saltText, 'base64url'), expected.length));
    return expected.length === derivedKey.length && crypto.timingSafeEqual(expected, derivedKey);
  } catch {
    return false;
  }
}

let decoyHashPromise = null;

/**
 * Luôn tốn một lần scrypt dù tài khoản có tồn tại hay không, để thời gian phản hồi
 * không tiết lộ username hợp lệ. `storedHash` rỗng/null => so với hash giả (luôn trả false).
 */
export async function verifyPasswordUniformTime(password, storedHash) {
  if (storedHash) return verifyPassword(password, storedHash);
  decoyHashPromise ||= hashPassword(crypto.randomBytes(24).toString('base64url'));
  await verifyPassword(password, await decoyHashPromise);
  return false;
}

