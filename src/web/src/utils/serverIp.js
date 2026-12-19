// Bản client của src/serverip/config.js (chỉ dùng để "Thử câu hỏi" trong UI; bot dùng bản server).
// Giữ logic fold/khớp giống nhau để kết quả xem thử trùng với hành vi thật.
export const DEFAULT_SERVER_IP_KEYWORDS = [
  'ip gi', 'ip server', 'ip may chu', 'ip cua', 'ip la gi', 'ip nhieu', 'ip bao nhieu',
  'cho xin ip', 'xin ip', 'cho minh ip', 'cho em ip', 'dia chi server', 'dia chi may chu',
  'what is the ip', 'whats the ip', 'server ip', 'ip address',
];

export const SERVER_IP_LIMITS = { replyTextMax: 1800, cooldown: [5, 600], messageLength: [20, 300] };

export function foldText(input) {
  return String(input ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Mỗi dòng một từ khóa → danh sách đã bỏ dấu, không trùng. */
export function parseKeywordLines(text) {
  return [...new Set(String(text ?? '').split(/\r?\n/).map(foldText).filter(Boolean))];
}

export function matchesServerIpQuestion(content, { keywords, maxMessageLength }) {
  const folded = foldText(content);
  if (!folded || folded.length > maxMessageLength) return false;
  const padded = ` ${folded} `;
  return keywords.some((keyword) => padded.includes(` ${keyword} `));
}
