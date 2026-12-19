// Parser markdown nhỏ, AN TOÀN cho nội dung do người dùng/AI nhập.
// Trả về cây node (không sinh chuỗi HTML) để component dựng bằng vnode: Vue tự escape mọi văn bản
// nên không cần v-html. Hỗ trợ: tiêu đề, đậm, nghiêng, code, khối code, danh sách, trích dẫn,
// đường kẻ và link http/https.

const INLINE_RE = new RegExp([
  '`([^`\\n]+)`', // 1: code
  '\\[([^\\]\\n]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)', // 2,3: link
  '\\*\\*(?=\\S)([^*\\n]+?)\\*\\*', // 4: đậm
  '(?<![*\\w])\\*(?=\\S)([^*\\n]+?)\\*(?!\\*)', // 5: nghiêng
].join('|'), 'g');
const MAX_INLINE_DEPTH = 3;

function safeHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Phân tích inline thành mảng node: {t:'text'|'code'|'strong'|'em'|'a', ...}. */
export function parseInline(text, depth = 0) {
  const source = String(text ?? '');
  const nodes = [];
  let last = 0;
  const pushText = (value) => { if (value) nodes.push({ t: 'text', v: value }); };
  const nested = (value) => (depth + 1 >= MAX_INLINE_DEPTH ? [{ t: 'text', v: value }] : parseInline(value, depth + 1));

  for (const match of source.matchAll(INLINE_RE)) {
    pushText(source.slice(last, match.index));
    last = match.index + match[0].length;
    const [, code, label, href, strong, em] = match;
    if (code !== undefined) nodes.push({ t: 'code', v: code });
    else if (label !== undefined) {
      const safe = safeHttpUrl(href);
      if (safe) nodes.push({ t: 'a', href: safe, c: nested(label) });
      else pushText(match[0]);
    } else if (strong !== undefined) nodes.push({ t: 'strong', c: nested(strong) });
    else nodes.push({ t: 'em', c: nested(em) });
  }
  pushText(source.slice(last));
  return nodes;
}

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const LIST_RE = /^\s*([-*•]|\d+[.)])\s+(.*)$/;
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const FENCE_RE = /^\s*```/;

/** Phân tích markdown thành mảng block: p | h | list | quote | hr | pre. */
export function parseMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let paragraph = [];
  let list = null;
  let inCode = false;
  let code = [];

  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ t: 'p', lines: paragraph });
    paragraph = [];
  };
  const closeList = () => { list = null; };

  for (const raw of lines) {
    if (FENCE_RE.test(raw)) {
      if (inCode) { blocks.push({ t: 'pre', v: code.join('\n') }); code = []; inCode = false; } else { flushParagraph(); closeList(); inCode = true; }
      continue;
    }
    if (inCode) { code.push(raw); continue; }
    if (!raw.trim()) { flushParagraph(); closeList(); continue; }

    const heading = HEADING_RE.exec(raw);
    if (heading) {
      flushParagraph(); closeList();
      // # => h3: giữ thứ bậc dưới tiêu đề trang.
      blocks.push({ t: 'h', level: Math.min(heading[1].length + 2, 6), c: parseInline(heading[2]) });
      continue;
    }
    if (HR_RE.test(raw)) { flushParagraph(); closeList(); blocks.push({ t: 'hr' }); continue; }

    const item = LIST_RE.exec(raw);
    if (item) {
      flushParagraph();
      const ordered = /\d/.test(item[1]);
      if (!list || list.ordered !== ordered) { list = { t: 'list', ordered, items: [] }; blocks.push(list); }
      list.items.push(parseInline(item[2]));
      continue;
    }

    if (raw.startsWith('> ') || raw === '>') {
      flushParagraph(); closeList();
      blocks.push({ t: 'quote', c: parseInline(raw.slice(2)) });
      continue;
    }

    closeList();
    paragraph.push(parseInline(raw.trim()));
  }

  if (inCode) blocks.push({ t: 'pre', v: code.join('\n') });
  flushParagraph();
  return blocks;
}

/** Rút gọn markdown thành văn bản thuần để làm đoạn xem trước (không chứa HTML). */
export function markdownExcerpt(source, max = 180) {
  const text = String(source ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+|>\s*)/gm, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}
