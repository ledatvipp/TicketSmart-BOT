/**
 * src/smartlearn/smartLearnQualityGate.js
 * Multi-Stage Quality Gates for SmartLearn Knowledge Ingestion (Feature 12 - Milestone 4)
 *
 * Implements Interface Contract #4 in PROJECT.md:
 * - Stage 1: scrubSecretsAndPII (Credit card Luhn check, JWT Base64URL, OpenSSH/PEM, API keys, Passwords, OTP, Discord snowflakes)
 * - Stage 2: checkCompleteness (Question >= 10 chars, Answer >= 20 chars, solution-oriented, rejects placeholders/procrastination)
 * - Stage 3: detectDuplicatesAndConflicts (Exact hash dedupe, token similarity, hasNegationMismatch, auto flag CONFLICTED & NEEDS_ADMIN)
 * - Stage 4: generateCanonicalFingerprint & approval validation
 * - Unified entry point: validateCandidateKnowledge(candidate, existingKnowledgeList, options)
 */

import crypto from 'crypto';
import { normalizeText, tokenize } from '../intelligence/text.js';

// ── Helpers ──────────────────────────────────────────────────────────────────

function clean(value, max = 4000) {
  return String(value ?? '')
    .replace(/@everyone|@here/gi, '@ everyone')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, max);
}

function safeJson(value, fallback = {}) {
  if (value && typeof value === 'object') return value;
  try {
    return JSON.parse(value || '');
  } catch {
    return fallback;
  }
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonicalize(value[k])]),
    );
  }
  return value;
}

// ── Luhn Algorithm Check (Credit Card Validation) ──────────────────────────

/**
 * Validates a numeric string against the Luhn algorithm (Mod 10).
 * Supports standard cards between 13 and 19 digits (Visa, MasterCard, Amex, etc.).
 * @param {string} numberString
 * @returns {boolean}
 */
export function isValidLuhn(numberString) {
  const digits = String(numberString ?? '').replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = parseInt(digits.charAt(i), 10);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

// ── JSON Credential Redaction ──────────────────────────────────────────────

export function redactJsonCredentials(value) {
  const text = String(value ?? '');
  const keyRegex = /"(?:password|pass|mat\s*khau|mật\s*khẩu|otp|2fa|token|secret|api[_ -]?key|apiKey|access[_-]?token|refresh[_-]?token|authorization)"\s*:\s*/gi;
  let match;
  let cursor = 0;
  let result = '';

  while ((match = keyRegex.exec(text))) {
    const start = keyRegex.lastIndex;
    let end = start;
    let quoted = false;
    let escaped = false;
    let depth = 0;

    for (; end < text.length; end++) {
      const char = text[end];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') {
          quoted = false;
          if (!depth) {
            end++;
            break;
          }
        }
      } else if (char === '"') {
        quoted = true;
      } else if (char === '{' || char === '[') {
        depth++;
      } else if (char === '}' || char === ']') {
        if (!depth) break;
        if (--depth === 0) {
          end++;
          break;
        }
      } else if (!depth && (char === ',' || /\s/.test(char))) {
        break;
      }
    }
    result += text.slice(cursor, start) + '"[REDACTED]"';
    cursor = end;
    keyRegex.lastIndex = end;
  }
  result += text.slice(cursor);

  return result.replace(/"(?:\\.|[^"\\])*"/g, (raw) => {
    try {
      const content = JSON.parse(raw);
      if (!/[{[]/.test(content) || !/password|token|secret|api.?key|otp|authorization/i.test(content)) return raw;
      const masked = redactJsonCredentials(content);
      return masked === content ? raw : JSON.stringify(masked);
    } catch {
      return raw;
    }
  });
}

// ── Stage 1: Scrub Secrets and PII ─────────────────────────────────────────

/**
 * Scrubs credentials, PII, keys, and tokens from text.
 * @param {string} value
 * @param {number} max
 * @returns {string}
 */
export function scrubSecretsAndPII(value, max = 4000) {
  let text = clean(redactJsonCredentials(value), max);

  // 1. Private Keys (PEM & OpenSSH)
  text = text.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi, '[PRIVATE_KEY]');
  text = text.replace(/\bssh-(?:rsa|ed25519|dss)\s+[A-Za-z0-9+/=]{40,}\b/gi, '[SSH_KEY]');

  // 2. JWT Tokens (Header.Payload.Signature Base64URL, supports RFC 7519 §6 Unsecured JWT and Base64 padding '=')
  text = text.replace(/\beyJ[A-Za-z0-9_=-]{10,}\.eyJ[A-Za-z0-9_=-]{10,}(?:\.[A-Za-z0-9_=-]*)?(?=[^A-Za-z0-9_=-]|$)/g, '[JWT_TOKEN]');

  // 3. Credit Card Numbers (with Luhn validation to avoid masking harmless numbers)
  text = text.replace(/\b(?:\d[ -]?){13,19}\b/g, (match) => {
    const rawDigits = match.replace(/\D/g, '');
    if (rawDigits.length >= 13 && rawDigits.length <= 19 && isValidLuhn(rawDigits)) {
      return '[CREDIT_CARD]';
    }
    return match;
  });

  // 4. Cloud & API Keys
  text = text.replace(/\bAKIA[0-9A-Z]{16}\b/g, '[API_KEY]');
  text = text.replace(/\b(?:sk-[A-Za-z0-9_-]{20,}|sk-or-v1-[A-Za-z0-9]{32,}|sk_live_[A-Za-z0-9]+)\b/g, '[API_KEY]');
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [TOKEN]');
  text = text.replace(/\b(?:sqlite|postgres|postgresql|mysql|mongodb):\/\/[^\s"']+\b/gi, '[DB_URI]');

  // 5. Passwords & Credentials in text (key: value or key=value)
  text = text.replace(/\b(password|pass|mat\s*khau|mật\s*khẩu|secret|token|api[_ -]?key)\b\s*[:=]\s*[^\s,;]+/gi, '$1: [REDACTED]');

  // 6. Standalone OTP / 2FA codes
  text = text.replace(/(?:\bmã\s*xác\s*nhận|\botp|\b2fa|\bcode)\s*[:#]?\s*([0-9]{4,8})\b/gi, '[OTP]');

  // 7. Discord Snowflakes (17-20 digits) & Mentions
  text = text.replace(/<@!?\d{15,22}>/g, '@user');
  text = text.replace(/\b\d{17,20}\b/g, '[SNOWFLAKE]');

  // 8. Long numbers (16 digits that were not Luhn valid, supporting space and hyphen formatting)
  text = text.replace(/\b(?:\d{4}[ -]?){3}\d{4}\b/g, '[LONG_ID]');

  // 9. Personal Contact / Network PII
  text = text.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL]');
  text = text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '[IP]');
  text = text.replace(/\b(?:\+?84|0)[ .-]?(?:\d[ .-]?){8,10}\b/g, '[PHONE]');

  return text.trim().slice(0, max);
}

// ── Stage 2: Completeness Check ───────────────────────────────────────────

const TRIVIAL_GREETINGS = new Set([
  'hi', 'hello', 'alo', 'chao', 'chao ad', 'chào', 'chào ad',
  'chao admin', 'chào admin', 'chao admin oi', 'chào admin ơi', 'chao ad oi', 'chào ad ơi',
  'test', 'ad oi', 'ad ơi', 'admin oi', 'admin ơi', 'help',
  'giup', 'giúp', 'giup voi', 'giúp với', 'co ai khong', 'có ai không',
]);

const TRIVIAL_ANSWERS = new Set([
  'ok', 'oke', 'okay', 'done', 'xong', 'da xong', 'đã xong',
  'da xu ly', 'đã xử lý', 'da xu ly xong', 'đã xử lý xong', 'fixed', 'đã fix', 'inbox', 'inbox ad',
  'pm ad', 'pm me', 'chờ tí', 'cho ti', 'đợi chút', 'doi chut',
  'liên hệ admin', 'lien he admin', 'liên hệ discord', 'lien he discord',
  'inbox minh', 'inbox mình', 'cho ad xu ly', 'chờ ad xử lý',
]);

const INQUIRY_PROBLEM_KEYWORDS = [
  'lam sao', 'làm sao', 'the nao', 'thế nào', 'o dau', 'ở đâu',
  'tai sao', 'tại sao', 'cach nao', 'cách nào', 'lenh gi', 'lệnh gì',
  'huong dan', 'hướng dẫn', 'loi', 'lỗi', 'bug', 'mat do', 'mất đồ',
  'khong vao duoc', 'không vào được', 'nap tien', 'nạp tiền', 'mua rank',
  'claim', 'bao ve dat', 'bảo vệ đất', 'giu do', 'giữ đồ', 'server', 'reset',
  'roll back', 'rollback', 'boss', 'koth', 'warp', 'spawn', 'dungeon',
  'mobcoin', 'auction', 'trade', 'shop', 'nap the', 'nạp thẻ',
  'how', 'what', 'where', 'why', 'can i', 'could i', 'issue', 'problem', 'lost', 'error',
];

// Mẫu câu hỏi đùa cợt / tán gẫu / cảm thán / rao vặt người chơi không phải câu hỏi hỗ trợ kỹ thuật/gameplay (VD: "Làm sao để sky đc 100mem đi ad")
const BANTER_QUESTION_PATTERNS = [
  /(?:^|\s)(?:\d+\s*mem|đông\s*mem|dong\s*mem|100\s*mem|full\s*mem|kéo\s*mem|keo\s*mem|tuyển\s*mem|tuyen\s*mem)(?=\s|[?!.,]|$)/iu,
  /(?:^|\s)(?:có\s*người\s*yêu|co\s*nguoi\s*yeu|có\s*ny|co\s*ny|tán\s*gái|tan\s*gai|kiếm\s*bồ|kiem\s*bo)(?=\s|[?!.,]|$)/iu,
  /(?:^|\s)(?:ăn\s*cơm\s*chưa|an\s*com\s*chua|ngủ\s*chưa|ngu\s*chua|đẹp\s*trai|dep\s*trai|xinh\s*gái|xinh\s*gai)(?=\s|[?!.,]|$)/iu,
  /(?:^|\s)(?:cho\s*em\s*xin\s*đồ|xin\s*ít\s*xu|xin\s*ít\s*tiền|tặng\s*em\s*rank|cho\s*xin\s*op|xin\s*creative|xin\s*fly|ad\s*phát\s*quà\s*đi)(?=\s|[?!.,]|$)/iu,
  /(?:^|\s)(?:ai\s*solo|solo\s*ko|solo\s*không|pvp\s*ko|ai\s*onl|có\s*ai\s*chơi|ai\s*cho\s*(?:em|mình|tôi)\s*vào\s*(?:đảo|is|clan))(?=\s|[?!.,]|$)/iu,
  /^(?:ai\s*(?:mua|bán)|cần\s*(?:mua|bán)\s+(?:cúp|kiếm|giáp|đồ|set|key|trứng))\b/iu,
];

// Mẫu câu trả lời đùa cợt / cà khịa / tán gẫu hoặc câu xin lỗi tự động của bot (VD: "Bro rủ cả lớp vô chơi đi")
const BANTER_ANSWER_PATTERNS = [
  /(?:^|\s)(?:rủ\s*cả\s*lớp|ru\s*ca\s*lop|rủ\s*cả\s*họ|ru\s*ca\s*ho|rủ\s*bạn\s*vô|ru\s*ban\s*vo)(?=\s|[?!.,]|$)/iu,
  /^(?:bro|mày|ê|ông|bà|chú|ku)\s+(?:rủ|kêu|bảo|lên|ra|đi\s*ngủ|nghỉ\s*game|xóa\s*game)/iu,
  /(?:^|\s)(?:hỏi\s*chúa|hoi\s*chua|bấm\s*alt\s*f4|bam\s*alt\s*f4|xóa\s*game\s*đi|xoa\s*game\s*di|đập\s*máy|dap\s*may|mua\s*máy\s*mới)(?=\s|[?!.,]|$)/iu,
  /(?:^|\s)(?:ai\s*biết\s*đâu|chịu\s*thôi|hên\s*xui|mơ\s*đi|còn\s*lâu|kệ\s*đi|kệ\s*mày|tự\s*tìm\s*hiểu|tự\s*mò\s*đi|biết\s*chết\s*liền|chờ\s*mùa\s*quýt)(?=\s|[?!.,]|$)/iu,
  /(?:mình\s*chưa\s*đủ\s*thông\s*tin\s*để\s*trả\s*lời|mình\s*chưa\s*có\s*tài\s*liệu\s*đã\s*duyệt|staff\s*sẽ\s*kiểm\s*tra\s*yêu\s*cầu\s*của\s*bạn|ai\s*đã\s*thu\s*thập\s*thông\s*tin\s*và\s*chuyển\s*staff)/iu,
  /(?:=\)\)+|:\)\)+|:v+|\bhaha+\b|\bhehe+\b|\blmao\b|\blol\b)/iu,
];

/**
 * Kiểm tra xem câu hỏi có phải câu đùa / tán gẫu ngoài lề hay không.
 */
export function isCasualOrBanterQuestion(question = '') {
  const cleanQ = clean(question, 2000);
  if (!cleanQ) return true;
  if (BANTER_QUESTION_PATTERNS.some((re) => re.test(cleanQ))) return true;
  const hasLaughMarker = /(?:=\)\)+|:\)\)+|:v+|\bhaha+\b|\bhehe+\b|\blmao\b)/iu.test(cleanQ);
  const hasHardTechSignal = /(?:(?:^|\s)(?:lỗi|bug|crash|lag|không\s*vào\s*được|mất\s*đồ|nạp|claim|island|skyblock|survival|smp|boxpvp|mod|password|mật\s*khẩu)(?=\s|[?!.,]|$)|\/[a-z]{2,})/iu.test(cleanQ);
  if (hasLaughMarker && !hasHardTechSignal) return true;
  return false;
}

/**
 * Kiểm tra xem câu trả lời của Helper/Staff có phải câu trêu đùa / tán gẫu không mang tính hướng dẫn hay không.
 */
export function isCasualOrBanterAnswer(answer = '') {
  const cleanA = clean(answer, 5000);
  if (!cleanA) return true;
  // Chặn tuyệt đối các câu thông báo fallback của chính AI
  if (/(?:mình\s*chưa\s*đủ\s*thông\s*tin\s*để\s*trả\s*lời|mình\s*chưa\s*có\s*tài\s*liệu\s*đã\s*duyệt|staff\s*sẽ\s*kiểm\s*tra\s*yêu\s*cầu\s*của\s*bạn|ai\s*đã\s*thu\s*thập\s*thông\s*tin\s*và\s*chuyển\s*staff)/iu.test(cleanA)) {
    return true;
  }
  const hasTechnicalCommand = /(?<![a-zA-Z0-9])\/[a-zA-Z][a-zA-Z0-9_-]{1,}/.test(cleanA);
  const hasTechnicalUrl = /https?:\/\/[^\s]+|www\.[^\s]+|<#\d{15,22}>/i.test(cleanA);
  const hasTechnicalGuide = /(?:gõ\s*lệnh|nhập\s*lệnh|dùng\s*lệnh|bấm\s*vô|bấm\s*vào|nhấn\s*vào|vào\s*menu|claim\s*menu|chuột\s*phải|chuột\s*trái|cài\s*đặt|tạo\s*ticket|mở\s*ticket|xác\s*thực)/iu.test(cleanA);

  if (BANTER_ANSWER_PATTERNS.some((re) => re.test(cleanA)) && !hasTechnicalCommand && !hasTechnicalUrl && !hasTechnicalGuide) {
    return true;
  }
  return false;
}

/**
 * Chuẩn hóa câu hỏi thô trong kênh chat thành câu hỏi tiếng Việt chuẩn, rõ ràng như SkyNet Bot:
 * VD: "ê mn làm sao để xóa claim trong game đi ad" -> "Làm thế nào để xóa claim trong game?"
 */
export function canonicalizeVietnameseQuestion(rawQuestion = '') {
  let q = clean(rawQuestion, 1500)
    .replace(/<@!?\d{15,22}>|<@&\d{15,22}>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!q) return '';

  // 1. Bỏ các từ gọi / đệm đầu câu ("ê", "alo", "ad ơi", "mn ơi", "cho em hỏi"...)
  q = q.replace(/^(?:(?:ê|e|alo|hi|hello|chào|ơi|ad|admin|mod|staff|helper|mn|mọi\s*người|ae|anh\s*em|bro|bạn\s*ơi|ad\s*ơi|admin\s*ơi|mn\s*ơi|ae\s*ơi)(?:\s+|[,!?.]+))+/iu, '').trim();
  q = q.replace(/^(?:cho\s*(?:mình|em|tôi|tui|tớ)\s*hỏi(?:\s*là|\s*chút|\s*tí|\s*xíu)?|hỏi\s*(?:tí|chút|xíu)|ai\s*biết|có\s*ai\s*biết)\s+/iu, '').trim();

  // 2. Bỏ các từ đệm cuối câu ("đi ad", "vậy ad", "vậy mn", "thế anh em", "vậy ạ", "nhỉ", "với ạ"...)
  q = q.replace(/\s+(?:đi\s*(?:ad|admin|ạ|mn|ae|anh\s*em|mọi\s*người)|vậy\s*(?:ad|admin|ạ|mn|ae|anh\s*em|mọi\s*người|nhỉ|trời)?|thế\s*(?:ad|admin|ạ|mn|ae|anh\s*em|mọi\s*người|nhỉ)?|nha\s*(?:ad|admin|mn|ae|anh\s*em)?|nhé\s*(?:ad|admin|mn|ae|anh\s*em)?|với\s*(?:ạ|ad|admin|mn|ae|anh\s*em)?|ạ|nhỉ|hả\s*(?:ad|mn|ae|anh\s*em)?|ad|admin|anh\s*em|mọi\s*người)[?!.\s]*$/iu, '').trim();

  // 3. Chuẩn hóa các từ viết tắt phổ biến sang tiếng Việt chuẩn có dấu (dùng Unicode boundary thay cho \b ASCII)
  const wordReplacements = [
    [/(?:^|(?<=\s))lam\s+sao\s+de(?=\s|[?!.,]|$)/giu, 'làm thế nào để'],
    [/(?:^|(?<=\s))làm\s+sao\s+để(?=\s|[?!.,]|$)/giu, 'làm thế nào để'],
    [/(?:^|(?<=\s))lam\s+the\s+nao\s+de(?=\s|[?!.,]|$)/giu, 'làm thế nào để'],
    [/(?:^|(?<=\s))cach\s+de(?=\s|[?!.,]|$)/giu, 'làm thế nào để'],
    [/(?:^|(?<=\s))cách\s+để(?=\s|[?!.,]|$)/giu, 'làm thế nào để'],
    [/(?:^|(?<=\s))(?:xoa|xoá)\s+claim(?=\s|[?!.,]|$)/giu, 'xóa claim'],
    [/(?:^|(?<=\s))(?:tạo|tao)\s+is(?=\s|[?!.,]|$)/giu, 'tạo đảo'],
    [/(?:^|(?<=\s))(?:xóa|xoa|xoá)\s+is(?=\s|[?!.,]|$)/giu, 'xóa đảo'],
    [/(?:^|(?<=\s))(?:về|ve)\s+is(?=\s|[?!.,]|$)/giu, 'về đảo'],
    [/(?:^|(?<=\s))trong\s+sv(?=\s|[?!.,]|$)/giu, 'trong server'],
    [/(?:^|(?<=\s))vao\s+sv(?=\s|[?!.,]|$)/giu, 'vào server'],
    [/(?:^|(?<=\s))vào\s+sv(?=\s|[?!.,]|$)/giu, 'vào server'],
    [/(?:^|(?<=\s))(?:dc|đc|dk|đk)(?=\s|[?!.,]|$)/giu, 'được'],
    [/(?:^|(?<=\s))(?:ko|k|kh|hok|hong|hông)(?=\s|[?!.,]|$)/giu, 'không'],
    [/(?:^|(?<=\s))ntn(?=\s|[?!.,]|$)/giu, 'như thế nào'],
    [/(?:^|(?<=\s))kieu\s+gi(?=\s|[?!.,]|$)/giu, 'như thế nào'],
    [/(?:^|(?<=\s))kiểu\s+gì(?=\s|[?!.,]|$)/giu, 'như thế nào'],
    [/(?:^|(?<=\s))nv(?=\s|[?!.,]|$)/giu, 'nhiệm vụ'],
    [/(?:^|(?<=\s))mk(?=\s|[?!.,]|$)/giu, 'mật khẩu'],
  ];
  for (const [pattern, rep] of wordReplacements) {
    q = q.replace(pattern, rep);
  }

  // Nếu câu bắt đầu bằng "cách <động từ>..." -> chuyển thành "Làm thế nào để <động từ>..."
  if (/^cách\s+(?:xóa|claim|tạo|nạp|mua|vào|dùng|sử\s*dụng|bật|tắt|chơi|nhận|đổi|lấy|mời|sửa|khắc\s*phục|đột\s*phá|tu\s*luyện|nâng\s*cấp|câu\s*cá|nuôi\s*gà|bán|giao\s*dịch|kết\s*hôn|liên\s*kết)(?=\s|$)/iu.test(q)) {
    q = q.replace(/^cách\s+/iu, 'Làm thế nào để ');
  } else if (/^(?:xóa|claim|tạo\s+đảo|nạp\s+thẻ|nạp\s+xu|nâng\s+cấp|đột\s+phá|nhận\s+kit|nhập\s+code)(?=\s).*(?:như\s+thế\s+nào|làm\s+sao)$/iu.test(q)) {
    q = `Làm thế nào để ${q.replace(/\s+(?:như\s+thế\s+nào|làm\s+sao)$/iu, '')}`;
  }

  q = q.replace(/\s+/g, ' ').replace(/[?!.]+$/, '').trim();
  if (!q) return clean(rawQuestion, 1500);

  // Viết hoa chữ cái đầu tiên và thêm dấu chấm hỏi chuẩn SkyNet Bot
  q = q.charAt(0).toUpperCase() + q.slice(1);
  if (!q.endsWith('?')) q += '?';
  return q;
}

/**
 * Làm sạch câu trả lời của Helper/Staff để hiển thị gọn gàng, lịch sự trên thẻ duyệt & Knowledge Base.
 * Nếu câu trả lời ngắn (10-20 ký tự) nhưng chứa lệnh kỹ thuật (/claim, /unclaim, /is...), tự động hoàn thiện câu.
 */
export function polishVietnameseAnswer(rawAnswer = '') {
  let a = clean(rawAnswer, 5000)
    .replace(/^(?:(?:ê|alo|ờ|à|ừ|thì)\s*,?\s*)+/iu, '')
    .trim();
  if (!a) return '';
  const hasSlashCommand = /(?<![a-zA-Z0-9])\/[a-zA-Z][a-zA-Z0-9_-]{1,}/.test(a);
  if (hasSlashCommand && a.length >= 3 && a.length < 20) {
    a = /^\/[a-zA-Z]/.test(a)
      ? `Bạn có thể sử dụng lệnh ${a} trong game nhé.`
      : `Bạn hãy ${a.charAt(0).toLowerCase() + a.slice(1).replace(/[.!]+$/, '')} trong game nhé.`;
  }
  return a.charAt(0).toUpperCase() + a.slice(1);
}

/**
 * Tự động sinh các biến thể câu hỏi đồng nghĩa (Paraphrase Aliases) từ câu hỏi chuẩn
 * giúp bot nhận diện đa dạng mọi cách hỏi của người chơi sau khi duyệt.
 */
export function generateVietnameseQuestionAliases(question = '', answer = '') {
  const canonical = canonicalizeVietnameseQuestion(question);
  if (!canonical) return [];
  const aliases = new Set([canonical]);

  const core = canonical
    .replace(/^(?:Làm\s+thế\s+nào\s+để|Làm\s+sao\s+để|Cách\s+để|Cách|Hướng\s+dẫn\s+cách|Hướng\s+dẫn)\s+/iu, '')
    .replace(/\s+(?:như\s+thế\s+nào|kiểu\s+gì|làm\s+sao)\?*$/iu, '')
    .replace(/\?+$/, '')
    .trim();

  if (core && core.length >= 4 && core.toLowerCase() !== canonical.replace(/\?+$/, '').toLowerCase()) {
    const lowerCore = core.charAt(0).toLowerCase() + core.slice(1);
    const upperCore = core.charAt(0).toUpperCase() + core.slice(1);
    aliases.add(`Làm thế nào để ${lowerCore}?`);
    aliases.add(`Làm sao để ${lowerCore}?`);
    aliases.add(`Cách ${lowerCore}`);
    aliases.add(`Hướng dẫn ${lowerCore}`);
    aliases.add(`${upperCore} như thế nào?`);
    aliases.add(`${upperCore} kiểu gì?`);

    const shortCore = lowerCore.replace(/\s+(?:trong\s+game|trong\s+server|ở\s+trong\s+game)$/iu, '').trim();
    if (shortCore && shortCore.length >= 4 && shortCore !== lowerCore) {
      const upperShort = shortCore.charAt(0).toUpperCase() + shortCore.slice(1);
      aliases.add(`Làm thế nào để ${shortCore}?`);
      aliases.add(`Làm sao để ${shortCore}?`);
      aliases.add(`Cách ${shortCore}`);
      aliases.add(`${upperShort} như thế nào?`);
      aliases.add(`${shortCore} như thế nào?`);
      aliases.add(`${upperShort} kiểu gì?`);
    }
  }

  const cmdMatches = [...String(answer || '').matchAll(/(?<![a-zA-Z0-9/])\/([a-zA-Z][a-zA-Z0-9_-]{1,24})/g)];
  for (const match of cmdMatches.slice(0, 2)) {
    const cmd = `/${match[1].toLowerCase()}`;
    aliases.add(`Cách dùng lệnh ${cmd}`);
  }

  return [...aliases].slice(0, 15);
}

/**
 * Trích xuất từ khóa kỹ thuật & lệnh game (/claim, /is, /rtp...) từ cả câu hỏi và câu trả lời.
 */
export function extractTechnicalKeywords(question = '', answer = '') {
  const combined = `${clean(question, 1500)} ${clean(answer, 3000)}`;
  const keywords = new Set();

  // Trích xuất mọi lệnh slash (/claim, /unclaim, /is, /rtp, /ah...)
  const cmdMatches = combined.matchAll(/(?<![a-zA-Z0-9/])\/([a-zA-Z][a-zA-Z0-9_-]{1,24})/g);
  for (const match of cmdMatches) {
    const cmd = match[1].toLowerCase();
    keywords.add(`/${cmd}`);
    keywords.add(cmd);
  }

  // Trích xuất các cụm từ khóa domain quan trọng nếu xuất hiện
  const domainPhrases = [
    'xoa claim', 'claim menu', 'bao ve dat', 'cuoc vang', 'tao dao', 'skyblock',
    'survival', 'smp', 'boxpvp', 'tu tien', 'dot pha', 'linh khi', 'nap the',
    'nap xu', 'giftcode', 'resource pack', 'xac thuc', 'lien ket discord',
    'cho dau gia', 'dungeon', 'cau ca', 'trang trai ga',
  ];
  const normCombined = normalizeText(combined, { fuzzy: false });
  for (const phrase of domainPhrases) {
    if (normCombined.includes(phrase)) keywords.add(phrase);
  }

  return [...keywords];
}

/**
 * Checks semantic and structural completeness of candidate Q&A.
 * @param {string} question
 * @param {string} answer
 * @param {Object} [context={}]
 * @returns {{ isComplete: boolean, reason: string | null }}
 */
export function checkCompleteness(question, answer, context = {}) {
  const cleanQ = clean(question, 2000);
  const cleanA = clean(answer, 5000);

  // 1. Question checks
  const normalizedQ = cleanQ.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (TRIVIAL_GREETINGS.has(normalizedQ)) {
    return { isComplete: false, reason: 'TRIVIAL_QUESTION' };
  }

  if (cleanQ.length < 10) {
    return { isComplete: false, reason: 'QUESTION_TOO_SHORT' };
  }

  if (isCasualOrBanterQuestion(cleanQ)) {
    return { isComplete: false, reason: 'CASUAL_OR_BANTER_QUESTION' };
  }

  // Check if question has inquiry marker or describes a problem
  const hasQuestionMark = cleanQ.includes('?');
  const hasInquiryKeywords = INQUIRY_PROBLEM_KEYWORDS.some((kw) => cleanQ.toLowerCase().includes(kw));
  const hasFormContext = Boolean(
    context.formFields &&
    (typeof context.formFields === 'object' || typeof context.formFields === 'string') &&
    JSON.stringify(context.formFields).length > 15
  );

  if (!hasQuestionMark && !hasInquiryKeywords && !hasFormContext) {
    return { isComplete: false, reason: 'NOT_A_PROBLEM_OR_QUESTION' };
  }

  // 2. Answer checks
  const normalizedA = cleanA.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (TRIVIAL_ANSWERS.has(normalizedA)) {
    return { isComplete: false, reason: 'TRIVIAL_ANSWER' };
  }

  if (isCasualOrBanterAnswer(cleanA)) {
    return { isComplete: false, reason: 'CASUAL_OR_BANTER_ANSWER' };
  }

  // Check procrastination / deferral answers that contain no actual solution
  const hasTechnicalCommand = /(?<![a-zA-Z0-9])\/[a-zA-Z][a-zA-Z0-9_-]{1,}/.test(cleanA);
  const hasTechnicalUrl = /https?:\/\/[^\s]+|www\.[^\s]+/i.test(cleanA);
  const hasTechnicalSteps = /(?:bước\s*\d|b\d\s*[:.]|\b\d+[.)]\s+[a-zA-Z]|thứ\s*(?:nhất|hai)|đầu\s*tiên|tiếp\s*theo)/i.test(cleanA);
  const hasTechnicalGuide = /(?:gõ lệnh|nhập lệnh|dùng lệnh|sử dụng lệnh|click|nhấp chuột|chuột phải|chuột trái|hướng dẫn|chế tạo|anvil|mending|claim|bấm vô|bấm vào|menu)/i.test(cleanA);
  const hasTechnicalSolution = hasTechnicalCommand || hasTechnicalUrl || hasTechnicalSteps || hasTechnicalGuide;

  const isDeferralPhrase = (
    /(?:inbox|pm|dm|nhắn(?: tin)?|liên hệ|liên lạc|gửi tin nhắn|gửi yêu cầu|tạo ticket|mở ticket|gặp|báo)\s+(?:trực tiếp\s+)?(?:với\s+|cho\s+)?(?:admin|ad|staff|discord|bqt|ban quản trị|hỗ trợ(?: viên)?|fanpage|kỹ thuật)/i.test(cleanA) ||
    /(?:inbox|pm|dm|nhắn(?: tin)?|liên hệ|liên lạc|báo)\s+(?:staff|admin|ad)\s+discord/i.test(cleanA) ||
    /(?:đã|da)\s+(?:tiếp nhận|nhận được|xem|ghi nhận|chuyển)[^.]*(?:chờ|đợi)?\s*(?:admin|ad|staff|xử lý)/i.test(cleanA) ||
    /(?:chờ|đợi)\s+(?:admin|ad|staff|bqt|kỹ thuật|xử lý)/i.test(cleanA)
  );

  if (isDeferralPhrase && !hasTechnicalSolution) {
    return { isComplete: false, reason: 'PROCRASTINATION_ANSWER' };
  }

  if (cleanA.length < 20) {
    return { isComplete: false, reason: 'ANSWER_TOO_SHORT' };
  }

  return { isComplete: true, reason: null };
}

// ── Stage 3: Deduplication and Conflict Detection ──────────────────────────

/**
 * Extracts concepts that are directly negated in Vietnamese text.
 * @param {string} text
 * @returns {Set<string>}
 */
export function negatedConcepts(text = '') {
  const tokens = tokenize(normalizeText(text, { fuzzy: false }), { fuzzy: false });
  const negators = new Set(['khong', 'chua', 'chang', 'cam', 'nghiem']);
  const bridges = new Set(['duoc', 'bi', 'se', 'can', 'nen', 'phai', 'co', 'the', 'con', 'tiep', 'tuc', 'cho', 'phep']);
  const concepts = new Set();

  for (let index = 0; index < tokens.length; index += 1) {
    if (!negators.has(tokens[index])) continue;
    for (let offset = 1; offset <= 6 && index + offset < tokens.length; offset += 1) {
      const token = tokens[index + offset];
      if (negators.has(token)) continue;
      if (bridges.has(token)) continue;
      if (token.length >= 3) {
        concepts.add(token);
        break;
      }
    }
  }
  return concepts;
}

/**
 * Detects if a concept is negated in one text but asserted in the other.
 * @param {string} left
 * @param {string} right
 * @returns {boolean}
 */
export function hasNegationMismatch(left = '', right = '') {
  const leftNegated = negatedConcepts(left);
  const rightNegated = negatedConcepts(right);
  if (!leftNegated.size && !rightNegated.size) return false;

  const leftTokens = new Set(tokenize(normalizeText(left, { fuzzy: false }), { fuzzy: false }));
  const rightTokens = new Set(tokenize(normalizeText(right, { fuzzy: false }), { fuzzy: false }));

  for (const concept of leftNegated) {
    if (rightTokens.has(concept) && !rightNegated.has(concept)) return true;
  }
  for (const concept of rightNegated) {
    if (leftTokens.has(concept) && !leftNegated.has(concept)) return true;
  }
  return false;
}

/**
 * Calculates vocabulary similarity using Jaccard + Coverage.
 * @param {string} a
 * @param {string} b
 * @returns {number} 0 to 1
 */
export function computeTokenSimilarity(a, b) {
  const leftText = normalizeText(a);
  const rightText = normalizeText(b);
  if (!leftText || !rightText) return 0;
  if (leftText === rightText) return 1;
  if (leftText.includes(rightText) || rightText.includes(leftText)) {
    const ratio = Math.min(leftText.length, rightText.length) / Math.max(leftText.length, rightText.length);
    return Math.max(0.82, ratio);
  }
  const left = new Set(tokenize(leftText, { fuzzy: false }));
  const right = new Set(tokenize(rightText, { fuzzy: false }));
  if (!left.size || !right.size) return 0;
  let common = 0;
  for (const token of left) if (right.has(token)) common += 1;
  const union = new Set([...left, ...right]).size;
  const jaccard = union ? common / union : 0;
  const coverage = common / Math.min(left.size, right.size);
  return Math.min(1, jaccard * 0.55 + coverage * 0.45);
}

/**
 * Detects duplicate or conflicting entries against existing knowledge articles / candidates.
 * @param {Object} candidate
 * @param {Array<Object>} existingKnowledgeList
 * @param {Object} [options={}]
 * @returns {Object}
 */
export function detectDuplicatesAndConflicts(candidate, existingKnowledgeList = [], options = {}) {
  const duplicateThreshold = Number(options.duplicateThreshold ?? 0.82);
  const conflictThreshold = Number(options.conflictThreshold ?? 0.70);

  const candidateQ = candidate.scrubbedQuestion || candidate.question || '';
  const candidateA = candidate.scrubbedAnswer || candidate.answer || '';
  const candidateQNorm = normalizeText(candidateQ, { fuzzy: false });
  const candidateQHash = crypto.createHash('sha256').update(candidateQNorm).digest('hex');
  const candidateCluster = String(candidate.clusterKey || candidate.clusterId || '').toLowerCase().trim();

  let maxSimilarity = 0;
  let duplicateOfId = null;
  let conflictWithId = null;
  let highestConflictScore = 0;
  let negationMismatchFound = false;

  for (const item of existingKnowledgeList || []) {
    if (!item) continue;
    // Cluster compatibility check
    if (candidateCluster && candidateCluster !== '*') {
      const itemScopes = String(item.clusterKeys || item.clusterKey || '*').toLowerCase().split(',').map((s) => s.trim());
      if (!itemScopes.includes('*') && !itemScopes.includes(candidateCluster)) {
        continue; // Different cluster scope, not a duplicate or conflict
      }
    }

    const itemQ = item.question || item.title || '';
    const itemA = item.answer || item.content || item.summary || '';
    const itemQNorm = normalizeText(itemQ, { fuzzy: false });
    const itemQHash = item.questionHash || crypto.createHash('sha256').update(itemQNorm).digest('hex');

    // 1. Exact Question Hash Match
    if (candidateQHash && itemQHash && candidateQHash === itemQHash) {
      const answerSim = computeTokenSimilarity(candidateA, itemA);
      const negMismatch = hasNegationMismatch(candidateA, itemA);

      if (negMismatch) {
        return {
          isDuplicate: false,
          isConflict: true,
          duplicateOfId: null,
          conflictWithId: item.id,
          conflictScore: 0.95,
          hasNegationMismatch: true,
          maxSimilarity: 1.0,
        };
      }
      if (answerSim >= 0.65) {
        return {
          isDuplicate: true,
          isConflict: false,
          duplicateOfId: item.id,
          conflictWithId: null,
          conflictScore: 0,
          hasNegationMismatch: false,
          maxSimilarity: 1.0,
        };
      }
      // Same question, completely different answers -> Conflict!
      return {
        isDuplicate: false,
        isConflict: true,
        duplicateOfId: null,
        conflictWithId: item.id,
        conflictScore: Math.max(0.75, 1 - answerSim),
        hasNegationMismatch: false,
        maxSimilarity: 1.0,
      };
    }

    // 2. Fuzzy Question Similarity Match
    const questionSim = computeTokenSimilarity(candidateQ, itemQ);
    if (questionSim > maxSimilarity) maxSimilarity = questionSim;

    if (questionSim >= duplicateThreshold) {
      const answerSim = computeTokenSimilarity(candidateA, itemA);
      const negMismatch = hasNegationMismatch(candidateA, itemA);

      if (negMismatch) {
        const conflictScore = Math.max(0.75, questionSim * 0.85);
        if (conflictScore >= conflictThreshold && conflictScore > highestConflictScore) {
          highestConflictScore = conflictScore;
          conflictWithId = item.id;
          negationMismatchFound = true;
        }
      } else if (answerSim >= 0.70) {
        duplicateOfId = item.id;
      } else if (answerSim < 0.35) {
        // High question similarity but divergent answer
        const conflictScore = questionSim * (1 - answerSim);
        if (conflictScore >= conflictThreshold && conflictScore > highestConflictScore) {
          highestConflictScore = conflictScore;
          conflictWithId = item.id;
          negationMismatchFound = false;
        }
      }
    }
  }

  if (conflictWithId) {
    return {
      isDuplicate: false,
      isConflict: true,
      duplicateOfId: null,
      conflictWithId,
      conflictScore: highestConflictScore,
      hasNegationMismatch: negationMismatchFound,
      maxSimilarity,
    };
  }

  if (duplicateOfId) {
    return {
      isDuplicate: true,
      isConflict: false,
      duplicateOfId,
      conflictWithId: null,
      conflictScore: 0,
      hasNegationMismatch: false,
      maxSimilarity,
    };
  }

  return {
    isDuplicate: false,
    isConflict: false,
    duplicateOfId: null,
    conflictWithId: null,
    conflictScore: 0,
    hasNegationMismatch: false,
    maxSimilarity,
  };
}

// ── Stage 4: Canonical Fingerprint Generation ─────────────────────────────

/**
 * Generates an immutable SHA-256 fingerprint from canonical snapshot fields.
 * @param {Object} data
 * @returns {string} 64-char hex string
 */
export function generateCanonicalFingerprint(data = {}) {
  const canonicalData = {
    question: clean(data.scrubbedQuestion || data.question, 2000),
    answer: clean(data.scrubbedAnswer || data.answer, 5000),
    clusterKey: String(data.clusterKey || data.clusterId || '').toLowerCase().trim() || null,
    optionId: String(data.optionId || '').trim() || null,
    formFields: data.formFields ? canonicalize(safeJson(data.formFields)) : null,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonicalData)).digest('hex');
}

// ── Unified Entry Point: validateCandidateKnowledge ───────────────────────

/**
 * Evaluates candidate knowledge against all quality gates.
 *
 * @param {Object} candidate - { question, answer, clusterId, clusterKey, optionId, formFields, guildId }
 * @param {Array<Object>} [existingKnowledgeList=[]] - Existing articles or candidates for dedupe/conflict
 * @param {Object} [options={}] - Threshold and validation options
 * @returns {Object} Quality gate result with isValid, scrubbed content, reasons, and fingerprint
 */
export function validateCandidateKnowledge(candidate, existingKnowledgeList = [], options = {}) {
  if (!candidate || typeof candidate !== 'object') {
    return {
      isValid: false,
      scrubbedQuestion: '',
      scrubbedAnswer: '',
      rejectionReason: 'INVALID_CANDIDATE_PAYLOAD',
      conflictWithId: null,
      duplicateOfId: null,
      fingerprint: '',
      metadata: { stagesPassed: [] },
    };
  }

  // ── Stage 1: Scrub Secrets and PII ──
  const scrubbedQuestion = scrubSecretsAndPII(candidate.question, 1500);
  const scrubbedAnswer = scrubSecretsAndPII(candidate.answer, 5000);
  const stagesPassed = ['stage1_scrubbing'];

  // ── Stage 2: Check Completeness ──
  const completeness = checkCompleteness(scrubbedQuestion, scrubbedAnswer, candidate);
  const fingerprint = generateCanonicalFingerprint({
    ...candidate,
    scrubbedQuestion,
    scrubbedAnswer,
  });

  if (!completeness.isComplete) {
    return {
      isValid: false,
      scrubbedQuestion,
      scrubbedAnswer,
      rejectionReason: completeness.reason,
      conflictWithId: null,
      duplicateOfId: null,
      fingerprint,
      metadata: {
        stagesPassed,
        completenessReason: completeness.reason,
      },
    };
  }
  stagesPassed.push('stage2_completeness');

  // ── Stage 3: Deduplication and Conflict Detection ──
  const dedupeResult = detectDuplicatesAndConflicts(
    { ...candidate, scrubbedQuestion, scrubbedAnswer },
    existingKnowledgeList,
    options,
  );

  if (dedupeResult.isDuplicate) {
    return {
      isValid: false,
      scrubbedQuestion,
      scrubbedAnswer,
      rejectionReason: 'DUPLICATE',
      duplicateOfId: dedupeResult.duplicateOfId,
      conflictWithId: null,
      fingerprint,
      metadata: {
        stagesPassed,
        similarityScore: dedupeResult.maxSimilarity,
      },
    };
  }

  if (dedupeResult.isConflict) {
    return {
      isValid: false,
      scrubbedQuestion,
      scrubbedAnswer,
      rejectionReason: 'CONFLICTED',
      conflictWithId: dedupeResult.conflictWithId,
      duplicateOfId: null,
      fingerprint,
      metadata: {
        stagesPassed,
        conflictScore: dedupeResult.conflictScore,
        hasNegationMismatch: dedupeResult.hasNegationMismatch,
        recommendedStatus: 'CONFLICTED',
        recommendedRiskLevel: 'ADMIN_REQUIRED',
      },
    };
  }
  stagesPassed.push('stage3_dedupe_conflict');

  // ── Stage 4: Approval validation & Output Structuring ──
  return {
    isValid: true,
    scrubbedQuestion,
    scrubbedAnswer,
    rejectionReason: null,
    conflictWithId: null,
    duplicateOfId: null,
    fingerprint,
    metadata: {
      stagesPassed: [...stagesPassed, 'stage4_fingerprint_approval'],
      similarityScore: dedupeResult.maxSimilarity || 0,
      conflictScore: 0,
      hasNegationMismatch: false,
      recommendedStatus: 'PENDING',
      recommendedRiskLevel: 'NORMAL',
    },
  };
}
