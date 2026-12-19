// Server IP: tự động trả lời địa chỉ IP Minecraft khi thành viên hỏi.
// Module thuần (không phụ thuộc Prisma/discord.js) để API validate và bot khớp câu hỏi cùng một logic.

// Từ khóa mặc định (đã bỏ dấu: khớp cả khi người dùng gõ có dấu hoặc không dấu).
export const DEFAULT_SERVER_IP_KEYWORDS = Object.freeze([
  'ip gi', 'ip server', 'ip may chu', 'ip cua', 'ip la gi', 'ip nhieu', 'ip bao nhieu',
  'cho xin ip', 'xin ip', 'cho minh ip', 'cho em ip', 'dia chi server', 'dia chi may chu',
  'what is the ip', 'whats the ip', 'server ip', 'ip address',
]);

export const DEFAULT_SERVER_IP_CONFIG = Object.freeze({
  enabled: false,
  replyText: '',
  keywords: DEFAULT_SERVER_IP_KEYWORDS,
  channelIds: [],
  cooldownSeconds: 15,
  maxMessageLength: 120,
});

export const SERVER_IP_LIMITS = Object.freeze({
  replyTextMax: 1800,
  keywordMax: 60,
  keywordCount: 50,
  channelCount: 100,
  cooldown: [5, 600],
  messageLength: [20, 300],
});

/** Bỏ dấu tiếng Việt, hạ chữ thường, chỉ giữ chữ-số và khoảng trắng đơn. */
export function foldText(input) {
  return String(input ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function parseObject(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value || '{}'); } catch { throw new Error('Cấu hình Server IP phải là JSON hợp lệ'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Cấu hình Server IP phải là object');
  return value;
}

const clampInt = (value, fallback, [min, max]) => (
  Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Math.floor(Number(value)))) : fallback
);

/** Từ khóa người dùng nhập (mảng hoặc mỗi dòng một từ) → danh sách đã bỏ dấu, không trùng. */
export function normalizeKeywords(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/\r?\n/);
  const seen = new Set();
  for (const item of list) {
    const folded = foldText(item).slice(0, SERVER_IP_LIMITS.keywordMax);
    if (folded) seen.add(folded);
    if (seen.size >= SERVER_IP_LIMITS.keywordCount) break;
  }
  return [...seen];
}

function normalizeIds(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[\s,]+/);
  return [...new Set(list.map((id) => String(id).trim()).filter((id) => /^\d{15,22}$/.test(id)))]
    .slice(0, SERVER_IP_LIMITS.channelCount);
}

/**
 * Chuẩn hóa cấu hình. Ném lỗi khi bật mà thiếu nội dung trả lời để tránh bot im lặng
 * (replyText rỗng khi enabled là cấu hình sai).
 */
export function normalizeServerIpConfig(value = {}) {
  const row = parseObject(value);
  const keywords = row.keywords === undefined ? [...DEFAULT_SERVER_IP_KEYWORDS] : normalizeKeywords(row.keywords);
  const config = {
    enabled: row.enabled === true,
    replyText: String(row.replyText ?? '').trim().slice(0, SERVER_IP_LIMITS.replyTextMax),
    keywords: keywords.length ? keywords : [...DEFAULT_SERVER_IP_KEYWORDS],
    channelIds: normalizeIds(row.channelIds),
    cooldownSeconds: clampInt(row.cooldownSeconds, DEFAULT_SERVER_IP_CONFIG.cooldownSeconds, SERVER_IP_LIMITS.cooldown),
    maxMessageLength: clampInt(row.maxMessageLength, DEFAULT_SERVER_IP_CONFIG.maxMessageLength, SERVER_IP_LIMITS.messageLength),
  };
  if (config.enabled && !config.replyText) throw new Error('Cần nhập nội dung trả lời (địa chỉ IP) trước khi bật Server IP');
  return config;
}

/** Như normalizeServerIpConfig nhưng không ném lỗi: dùng ở bot/đọc cấu hình đã lưu (sai → tắt). */
export function readServerIpConfig(value) {
  try {
    return normalizeServerIpConfig(value || {});
  } catch {
    return { ...DEFAULT_SERVER_IP_CONFIG, keywords: [...DEFAULT_SERVER_IP_KEYWORDS], channelIds: [] };
  }
}

/**
 * Khớp theo ranh giới từ trên chuỗi đã bỏ dấu: "ip" không khớp trong "skip", "vip", "tip".
 * @returns {boolean}
 */
export function matchesServerIpQuestion(content, config) {
  const folded = foldText(content);
  if (!folded || folded.length > config.maxMessageLength) return false;
  const padded = ` ${folded} `;
  return config.keywords.some((keyword) => padded.includes(` ${keyword} `));
}
