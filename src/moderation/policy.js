import { createHash } from 'node:crypto';
import { isSafeLearnedPattern, validId } from './config.js';

export const MODERATION_KINDS = Object.freeze([
  'moderation-delete',
  'moderation-remind',
  'moderation-timeout',
  'moderation-log',
  'moderation-manual',
  'moderation-warn-notice',
  'moderation-slowmode',
]);

export const TICKET_KINDS = Object.freeze([
  'auto-close',
  'auto-escalate',
  'sla-breach',
  'delete-channel',
  'admin-ticket-reply',
]);

export const normalizeContent = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export function similarity(a, b) {
  a = normalizeContent(a);
  b = normalizeContent(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const grams = (s) => new Set([...s].slice(0, -2).map((_, i) => s.slice(i, i + 3)));
  const x = grams(a);
  const y = grams(b);
  return x.size && y.size ? 2 * [...x].filter((v) => y.has(v)).length / (x.size + y.size) : 0;
}

export function spamEvidence(history, now = Date.now()) {
  const latest = history.at(-1);
  if (!latest?.content) return [];
  const similar = history.filter((m) => now - m.at <= 15_000 && similarity(m.content, latest.content) >= 0.9);
  if (similar.length >= 5) return similar;
  const same = history.filter((m) => now - m.at <= 30_000 && normalizeContent(m.content) === normalizeContent(latest.content));
  return new Set(same.map((m) => m.channelId)).size >= 3 ? same : [];
}

export function blockedDomain(content, domains) {
  for (const match of String(content || '').matchAll(/https?:\/\/[^\s<>]+/gi)) {
    try {
      const host = new URL(match[0]).hostname.toLowerCase();
      if (domains.some((d) => host === d || host.endsWith(`.${d}`))) return host;
    } catch {
      /* malformed URLs have no automatic action */
    }
  }
  return null;
}

export function validateDecision(data, allowedIds) {
  if (!data || typeof data !== 'object' || typeof data.confirmed !== 'boolean' || !['clean', 'spam', 'toxic', 'drama', 'rmt', 'scam'].includes(data.category)) return null;
  if (typeof data.confidence !== 'number' || !Number.isFinite(data.confidence) || data.confidence < 0 || data.confidence > 1) return null;
  if (!Array.isArray(data.messageIds) || data.messageIds.length > 40 || data.messageIds.some((id) => !validId(id) || !allowedIds.includes(id))) return null;
  if (typeof data.reason !== 'string' || data.reason.length > 500) return null;
  return {
    confirmed: data.confirmed,
    category: data.category,
    confidence: data.confidence,
    messageIds: [...new Set(data.messageIds)],
    reason: data.reason,
  };
}

export const evidenceHash = (ids) => createHash('sha256').update([...ids].sort().join(':')).digest('hex').slice(0, 24);
export const contentHash = (content) => createHash('sha256').update(String(content || '')).digest('hex');

export function isPublicChannel(channel, guild) {
  return channel?.type === 0 && channel.permissionsFor?.(guild.roles.everyone)?.has('ViewChannel') === true;
}

export function isSelectedModerationChannel(channel, guild, config) {
  if (!channel || channel.type !== 0 || !config.channelIds.includes(channel.id) || /-\d{4}$/.test(channel.name || '')) return false;
  const me = guild.members?.me;
  return me ? channel.permissionsFor?.(me)?.has(['ViewChannel', 'ReadMessageHistory']) === true : isPublicChannel(channel, guild);
}

export function discordInviteCodes(content = '') {
  const codes = [];
  for (const match of String(content).matchAll(/(?:https?:\/\/)?(?:www\.)?(?:discord\.gg\/[A-Za-z0-9_-]+|discord(?:app)?\.com\/invite\/[A-Za-z0-9_-]+)(?![A-Za-z0-9_.-])/gi)) {
    const start = match.index;
    if (start && /[A-Za-z0-9@._/-]/.test(String(content)[start - 1])) continue;
    try {
      const url = new URL(/^https?:/i.test(match[0]) ? match[0] : `https://${match[0]}`);
      if (!['discord.gg', 'www.discord.gg', 'discord.com', 'www.discord.com', 'discordapp.com', 'www.discordapp.com'].includes(url.hostname.toLowerCase())) continue;
      codes.push(url.pathname.split('/').filter(Boolean).at(-1));
    } catch {
      /* Only exact Discord invite hosts are meaningful. */
    }
  }
  return [...new Set(codes)].slice(0, 5);
}

// Bảng ánh xạ ký tự đồng hình (Cyrillic / Greek Homoglyphs) dùng để giả chữ Latin lách luật
const HOMOGLYPH_MAP = Object.freeze({
  а: 'a', е: 'e', і: 'i', ї: 'i', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x',
  к: 'k', м: 'm', т: 't', в: 'b', н: 'h', ѕ: 's', ј: 'j', ԁ: 'd', ԛ: 'q',
  α: 'a', ε: 'e', ι: 'i', ο: 'o', ρ: 'p', ν: 'v', κ: 'k', τ: 't', χ: 'x',
});
const HOMOGLYPH_RE = /[аеіїорсухкмтвнѕјԁԛαειορνκτχ]/gu;
const HAS_HOMOGLYPH_RE = new RegExp(HOMOGLYPH_RE.source, 'u');
const INVISIBLE_CHARS_RE = /[\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF\u00AD\u034F\u180E]/g;
const HAS_INVISIBLE_CHAR_RE = /[\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF\u00AD\u034F\u180E]/;
const DISCORD_TOKEN_STRIP_RE = /<a?:\w+:\d{15,22}>|<@!?\d{15,22}>|<@&\d{15,22}>|<#\d{15,22}>|https?:\/\/[^\s<>]+/gi;

// Ngữ cảnh hợp lệ cần bảo vệ tuyệt đối (ví dụ: hạt/quả/gỗ óc chó, laptop/màn hình Dell)
const BENIGN_PHRASE_MASK_RE = /(?:^|[^\p{L}\p{N}])(?:(?:quả|qua|hạt|hat|nhân|nhan|sữa|sua|bánh|banh|dầu|dau|cây|cay|gỗ|go|màu|mau)\s+(?:óc\s*chó|oc\s*cho)|(?:laptop|máy\s*tính|may\s*tinh|màn\s*hình|man\s*hinh|pc|hãng|hang|dòng|dong)\s+dell)(?=$|[^\p{L}\p{N}])/giu;

// Khiên bảo vệ từ đã có dấu đúng nghĩa trong sáng:
// Khi người chơi gõ nửa có dấu nửa không dấu (vd: "bị mất các đồ", "nuôi con lợn", "làm cho dễ", "đủ mà", "mày ngủ chưa", "thay ốc cũ"),
// các từ đã có dấu khác nghĩa với từ chửi sẽ được giữ nguyên / che an toàn để KHÔNG BAO GIỜ bị gộp nhầm sang từ không dấu!
const INNOCENT_ACCENTED_WORDS_RE = /(?:^|[^\p{L}\p{N}])(các|cắc|cạc|lớn|lợn|lộn|lơn|buổi|bưởi|đeo|dẻo|đèo|ốc|đủ|dư|dù|đù|dự|đi|dì|dị|chỗ|để|dễ|dể|bón|bồn|thắng|tháng|thẳng|ngủ|ngũ|ngụ|bột|bọt|sữa|phở|phố|phó|phổ|cũ|cứ|cụ|cú|cử|cư|cự)(?=$|[^\p{L}\p{N}])/giu;

// Ngữ cảnh mặc đồ / trang bị / thức ăn cho từ "deo" không dấu (đeo giáp, đeo cánh, kẹo dẻo, qua đèo...)
const WEARABLE_OR_BENIGN_DEO_CONTEXT_RE = /(?:^|[^\p{L}\p{N}])(giap|canh|elytra|mu|non|ao|quan|giay|nhan|day|vong|khien|totem|bua|ngoc|phu\s*kien|trang\s*bi|skin|cape|pet|balo|tui|kinh|mat\s*na|keo|banh|dat|nhua|qua\s*deo|leo\s*deo|duong\s*deo|slot|tay\s*phu|offhand|armor)(?=$|[^\p{L}\p{N}])/iu;

// Ngữ cảnh giấc ngủ cho từ "ngu" không dấu (đi ngủ, buồn ngủ, ngủ chưa, phòng ngủ...)
const SLEEP_BENIGN_CONTEXT_RE = /(?:^|[^\p{L}\p{N}])(buon\s*ngu|di\s*ngu|dang\s*ngu|moi\s*ngu|chua\s*ngu|ngu\s*chua|ngu\s*roi|ngu\s*day|ngu\s*som|ngu\s*tre|ngu\s*muon|ngu\s*ngon|ngu\s*say|ngu\s*quen|ngu\s*guc|ngu\s*trua|ngu\s*dong|phong\s*ngu|giuong\s*ngu|mat\s*ngu|thieu\s*ngu|do\s*ngu)(?=$|[^\p{L}\p{N}])/iu;

// 0. Cố tình che dấu sao / ký hiệu hoặc dùng số Leetspeak để viết từ tục (c*c, c4c, l*n, l0n, l0z, 0c ch0, d1tme, d3o, $úc vật...)
// Người chơi bình thường gõ thiếu dấu KHÔNG BAO GIỜ gõ "c4c", "l0n", "0c ch0", "d3o", "c*c", "d!tme" -> Độ chính xác 100%!
const OBVIOUS_OBFUSCATION_PATTERNS = [
  /(?:^|[^\p{L}\p{N}*@#$%])(c[*@#$%4]+c|k[*@#$%4]+c|l[*@#$%0]+[nz]|đ[*@#$%03]+[tmokch]|đ[30]o+|d[1!]+t\s*m[e3]?|d[*@#$%]+t\s*m|v\s*[*@#$%]+\s*[lk]|v[4@]i\s*l[0o][nz]|đ\s*[*@#$%]+\s*m|[s$][0uú]c\s*v[4aậ]t|0c\s*ch[0oó]|0c\s*l[0o][nz]|0c\s*c[4u]c?|nhu\s*c[4*]c|f[*@#$%]+k|b[*@#$%]+tch|sh[*@#$%]+t)(?=$|[^\p{L}\p{N}*@#$%])/iu,
  /(?:^|[^\p{L}\p{N}])((?:sv|server|sever|ad|admin|staff|mod)\b[^.!?\n]{0,20}\bd3[0o]\s*(?:sua|fix|lam|rep|duyet|check)|d3[0o]\s*(?:sua|fix|lam|rep)\s*(?:sv|server|loi|lag))(?=$|[^\p{L}\p{N}])/iu,
];

// 0B. Bộ mẫu TỪ TỤC VIẾT RÕ RÀNG CÓ DẤU (không viết tắt, không chèn ký tự lách/homoglyph):
// Chỉ nhóm này mới tính lượt vi phạm để leo thang Auto-Timeout (#1/3 -> #3/3).
// Các biến thể viết lách, teencode, che ký tự, viết tắt, hoặc thiếu dấu sẽ chỉ xóa tin nhắn + nhắc nhở nhẹ nhàng.
const EXPLICIT_CLEAR_TOXIC_PATTERNS = [
  /(?:^|[\s,.!?'"()“”‘’])(địt\s*mẹ|địt\s*con\s*mẹ|địt\s*cụ|địt\s*cha|địt\s*bố|địt\s*bà|địt\s*ông|địt\s*cả\s*lò|địt\s*tổ\s*sư|địt|đụ\s*má|đụ\s*mẹ|đụ\s*con\s*đĩ|đụ\s*con\s*mẹ|đụ\s*cha|đụ\s*bà|đụ\s*mày|đéo\s*(?:mẹ|cụ|cha|sửa|hiểu|biết|làm|chơi|ổn|được|dc|ra\s*gì)|cái\s*đéo|làm\s*đéo|như\s*đéo|(?:sv|server|sever|ad|admin|staff|mod)\s*(?:lag\s*thì\s*|lỗi\s*thì\s*)?đéo|mả\s*cha\s*mày|mả\s*mẹ\s*mày|tổ\s*sư\s*mày|tổ\s*cha\s*mày|tiên\s*sư\s*mày|cả\s*lò\s*nhà\s*mày|dòng\s*họ\s*nhà\s*mày|dòng\s*họ\s*mày|bàn\s*thờ\s*nhà\s*mày|con\s*mẹ\s*mày|con\s*mẹ\s*nó|con\s*bà\s*mày)(?=$|[\s,.!?'"()“”‘’])/iu,
  /(?:^|[\s,.!?'"()“”‘’])(con\s*cặc|cái\s*cặc|vãi\s*cặc|bú\s*cặc|ngậm\s*cặc|mút\s*cặc|ăn\s*cặc|đầu\s*cặc|mặt\s*cặc|nứng\s*cặc|như\s*cặc|óc\s*cặc|não\s*cặc|hãm\s*cặc|cặc|con\s*lồn|cái\s*lồn|vãi\s*lồn|xạo\s*lồn|mặt\s*lồn|nứng\s*lồn|liếm\s*lồn|bú\s*lồn|như\s*lồn|óc\s*lồn|não\s*lồn|hãm\s*lồn|mõm\s*lồn|lồn|đầu\s*buồi|con\s*buồi|cái\s*buồi|bú\s*buồi|ăn\s*buồi|vãi\s*buồi|như\s*buồi|óc\s*buồi|buồi|đầu\s*bồi|đầu\s*khấc|bú\s*dái|liếm\s*dái)(?=$|[\s,.!?'"()“”‘’])/iu,
  /(?:^|[\s,.!?'"()“”‘’])(óc\s*(?:chó|lợn|heo|bò|trâu|vật|cứt|cặc|lồn|buồi|bồi|dái|bã\s*đậu)|(?:sv|server|sê\s*vơ|sever|ad|admin|staff|mod|bot)\s+(?:rác\s*rưởi|ngu|phế\s*vật|ăn\s*hại|súc\s*vật|chó\s*đẻ|như\s*cứt)|não\s*(?:chó|lợn|heo|bò|tàn|phẳng|cứt|cặc|lồn)|thiểu\s*năng|bại\s*não|tật\s*não|khuyết\s*tật\s*não|súc\s*vật|súc\s*sinh|đồ\s*phế\s*vật|thằng\s*phế\s*vật|chó\s*đẻ|đồ\s*chó\s*đẻ|con\s*chó\s*rách|thằng\s*chó|lũ\s*chó|bọn\s*chó|mõm\s*chó|con\s*đĩ|con\s*phò|đồ\s*đĩ|đĩ\s*mẹ|phò\s*rách)(?=$|[\s,.!?'"()“”‘’])/iu,
  /(?:^|[\s,.!?'"()“”‘’])(thằng\s*ngu|thk\s*ngu|tk\s*ngu|thg\s*ngu|càng\s*ngu|tật\s*ngu|thằng\s*càng\s*ngu|thk\s*càng\s*ngu|mày\s*ngu|mày\s*bị\s*ngu|m\s*bị\s*ngu|ngu\s*lồn|ngu\s*cặc|ngu\s*như\s*(?:bò|chó|lợn|heo)|ngu\s*ngục|ngu\s*đần|ngu\s*học|ngu\s*xuẩn|bọn\s*ngu|lũ\s*ngu|tụi\s*ngu|đồ\s*mất\s*dạy|thằng\s*mất\s*dạy|con\s*mất\s*dạy|thằng\s*vô\s*học|đồ\s*vô\s*học|đồ\s*khốn\s*nạn|thằng\s*khốn\s*nạn|cút\s*mẹ\s*mày|câm\s*mẹ\s*mồm|câm\s*cái\s*mồm|câm\s*họng\s*đi|câm\s*mõm|ngậm\s*mõm|bớt\s*sủa|ăn\s*cứt|bốc\s*cứt)(?=$|[\s,.!?'"()“”‘’])/iu,
  /(?:^|[\s,.!?'"()“”‘’])(kill\s*yourself|motherfucker|fuck\s*you|fuck\s*off|piece\s*of\s*shit|son\s*of\s*a\s*bitch|suck\s*my\s*dick)(?=$|[\s,.!?'"()“”‘’])/iu,
];

// 1. Bộ mẫu Toxic CÓ DẤU TIẾNG VIỆT (độ chính xác cao nhờ thanh điệu & dấu mũ: đéo ≠ đeo, óc ≠ ốc, lồn ≠ lớn, cặc ≠ các)
const ACCENTED_TOXIC_PATTERNS = [
  // Chửi thề phụ huynh / gia đình & từ chửi nặng có dấu (không chặn câu cảm thán 'đm lag thế' nếu không nhắm vào người/sv)
  /(?:^|[^\p{L}\p{N}])(địt\s*mẹ|địt\s*con\s*mẹ|địt\s*cụ|địt\s*cha|địt\s*bố|địt\s*bà|địt\s*ông|địt\s*cả\s*lò|địt\s*tổ\s*sư|địt\s*mọe|địt\s*mịa|địt|đjt\s*mẹ|đjt|đụ\s*má|đụ\s*mẹ|đụ\s*mọe|đụ\s*mịa|đụ\s*con\s*đĩ|đụ\s*con\s*mẹ|đụ\s*cha|đụ\s*bà|đụ\s*mày|đụ\s*mạ|đéo\s*(?:mẹ|cụ|cha|sửa|hiểu|biết|làm|chơi|ổn|được|dc|ra\s*gì)|cái\s*đéo|làm\s*đéo|như\s*đéo|(?:sv|server|sever|ad|admin|staff|mod)\s*(?:lag\s*thì\s*|lỗi\s*thì\s*)?đéo|đmm+|đkmm+|đcmm+|đkm+|đcm\s*(?:mày|may|thằng|thg|thk|sv|ad|admin)|đm\s*(?:mày|may|thằng|thg|thk|tk|sv|ad|admin)|cái\s*đm|mả\s*cha\s*mày|mả\s*mẹ\s*mày|tổ\s*sư\s*mày|tổ\s*cha\s*mày|tiên\s*sư\s*mày|cả\s*lò\s*nhà\s*mày|dòng\s*họ\s*nhà\s*mày|dòng\s*họ\s*mày|bàn\s*thờ\s*nhà\s*mày|con\s*mẹ\s*mày|con\s*mẹ\s*nó|con\s*bà\s*mày)(?=$|[^\p{L}\p{N}])/iu,

  // Từ ngữ tục tĩu / Bộ phận nhạy cảm có dấu rõ ràng (cặc, lồn, buồi, đb...)
  /(?:^|[^\p{L}\p{N}])(con\s*cặc+|cái\s*cặc+|vãi\s*cặc+|bú\s*cặc+|ngậm\s*cặc+|mút\s*cặc+|ăn\s*cặc+|đầu\s*cặc+|mặt\s*cặc+|nứng\s*cặc+|như\s*cặc+|óc\s*cặc+|não\s*cặc+|hãm\s*cặc+|cặc+|cặk+|kặc+|cẹc+|con\s*lồn+|cái\s*lồn+|vãi\s*lồn+|xạo\s*lồn+|mặt\s*lồn+|nứng\s*lồn+|liếm\s*lồn+|bú\s*lồn+|như\s*lồn+|óc\s*lồn+|não\s*lồn+|hãm\s*lồn+|mõm\s*lồn+|lồn+|lồz+|cái\s*lìn+|con\s*lìn+|vãi\s*lìn+|mặt\s*lìn+|xạo\s*lìn+|đầu\s*buồi+|con\s*buồi+|cái\s*buồi+|bú\s*buồi+|ăn\s*buồi+|vãi\s*buồi+|như\s*buồi+|óc\s*buồi+|buồi+|đầu\s*bồi+|đầu\s*khấc+|cái\s*đb+|như\s*đb+|ăn\s*đb+|đầu\s*đb+|bú\s*cu+|mút\s*cu+|ngậm\s*cu+|bú\s*ku+|bú\s*dái+|liếm\s*dái+)(?=$|[^\p{L}\p{N}])/iu,

  // Xúc phạm trí tuệ / nhân phẩm & công kích Server / Staff có dấu ("sv óc", "óc cu", "óc chó", "sv rác"...)
  /(?:^|[^\p{L}\p{N}])(óc\s*(?:chó|lợn|heo|bò|trâu|vật|cứt|cặc|kặc|lồn|loz|buồi|bồi|cu|ku|dái|bã\s*đậu)+|(?:sv|server|sê\s*vơ|sever|ad|admin|staff|mod|bot)\s*óc+|(?:sv|server|sever|ad|admin|staff|mod)\s+(?:rác\s*rưởi|rác\s*vl|rác\s*vcl|ngu|phế\s*vật|ăn\s*hại|súc\s*vật|chó\s*đẻ|như\s*cứt)+|não\s*(?:chó|lợn|heo|bò|tàn|phẳng|cứt|cặc|lồn)+|thiểu\s*năng+|bại\s*não+|tật\s*não+|khuyết\s*tật\s*não+|súc\s*vật+|súc\s*sinh+|đồ\s*phế\s*vật+|thằng\s*phế\s*vật+|chó\s*đẻ+|đồ\s*chó\s*đẻ+|con\s*chó\s*rách+|thằng\s*chó+|lũ\s*chó+|bọn\s*chó+|mõm\s*chó+|con\s*đĩ+|con\s*phò+|đồ\s*đĩ+|đĩ\s*mẹ+|phò\s*rách+)(?=$|[^\p{L}\p{N}])/iu,

  // Công kích cá nhân nặng có dấu (thằng ngu, càng ngu, mất dạy, vô học, câm mồm...)
  /(?:^|[^\p{L}\p{N}])(thằng\s*ngu+|thk\s*ngu+|tk\s*ngu+|thg\s*ngu+|càng\s*ngu+|tật\s*ngu+|thằng\s*càng\s*ngu+|thk\s*càng\s*ngu+|mày\s*ngu+|mày\s*bị\s*ngu+|m\s*bị\s*ngu+|ngu\s*lồn+|ngu\s*cặc+|ngu\s*cc+|ngu\s*cl+|ngu\s*vcl+|ngu\s*vkl+|ngu\s*như\s*(?:bò|chó|lợn|heo)+|ngu\s*ngục+|ngu\s*đần+|ngu\s*học+|ngu\s*xuẩn+|bọn\s*ngu+|lũ\s*ngu+|tụi\s*ngu+|đồ\s*mất\s*dạy+|thằng\s*mất\s*dạy+|con\s*mất\s*dạy+|thằng\s*vô\s*học+|đồ\s*vô\s*học+|đồ\s*khốn\s*nạn+|thằng\s*khốn\s*nạn+|cút\s*mẹ\s*mày+|câm\s*mẹ\s*mồm+|câm\s*cái\s*mồm+|câm\s*họng\s*đi+|câm\s*mõm+|ngậm\s*mõm+|bớt\s*sủa+|ăn\s*cứt+|bốc\s*cứt+)(?=$|[^\p{L}\p{N}])/iu,
];

// 2. Bộ mẫu KHÔNG DẤU / THIẾU DẤU ĐỘ CHÍNH XÁC CAO (ĐÃ HẠ BỚT NHẠY CẢM ĐỂ TRÁNH FALSE POSITIVE):
// Tuyệt đối KHÔNG bắt các từ không dấu đa nghĩa ("con lon" = con lợn, "con cac" = còn các, "cho de" = cho dễ/chỗ để,
// "bon cho" = bón cho, "du ma" = đủ mà, "con di" = còn đi, "vai buoi" = vài buổi, "may ngu" = mày ngủ, "vcl/vl" cảm thán).
// Chỉ bắt những từ viết tắt tục 100% không trùng từ thường (ditme, duma viết liền, dmm, dkm, loz, cak, thg lol...)
// hoặc câu công kích trực diện có chủ đích nhắm vào Server / Staff / Thành viên khác!
const UNAMBIGUOUS_UNACCENTED_TOXIC_PATTERNS = [
  // Từ chửi thề không trùng bất kỳ từ tiếng Việt trong sáng nào
  /(?:^|[^\p{L}\p{N}])(dit\s*me+|ditme+|ddit\s*me+|dditme+|dit\s*con\s*me+|ditconme+|dit\s*cu+|ditcu+|dit\s*cha+|dit\s*bo+|dit\s*ba+|dit\s*ca\s*lo+|dit\s*to\s*su+|dit\s*may+|djt\s*me+|djtme+|djt\s*may+|djt\s*con\s*me+|duma+|dduma+|dume+|ddume+|du\s*ma\s*may+|du\s*me\s*may+|du\s*con\s*me\s*may+|dmm+|ddmm+|dkmm+|dcmm+|dkm+|ddkm+|dcm+|ddcm+|dm\s*(?:may|thang|thg|thk|tk|sv|ad|admin)|clmm+|clm+|cmnl+|clgt+|vlon+|vloz+|vcac+|vkac+|con\s*me\s*may|ma\s*cha\s*may|ma\s*me\s*may|to\s*su\s*may|to\s*cha\s*may|tien\s*su\s*may|ca\s*lo\s*nha\s*may|dong\s*ho\s*nha\s*may|ban\s*tho\s*nha\s*may)(?=$|[^\p{L}\p{N}])/iu,

  // Biến thể teencode cố ý lách chữ tục (loz, cak, cawcj, loonf, "thg lol", "mặt lol", "xạo lol", "như cc")
  /(?:^|[^\p{L}\p{N}])(loz+|loonf+|cawcj+|buooif+|(?:con|cai|mat|vai|nhu|bu|an|dau)\s*(?:cak+|kak+)|(?:thang|thg|thk|tk|mat|mom|xao|xam|oc|nao|ngu|ham)\s+(?:lol+|lz+|loz+)|nhu\s*cc|an\s*cc|cai\s*cc|cc\s*may|nhu\s*cl|an\s*cl|cai\s*cl|cl\s*may|(?:lm|lam)\s*an\s*nhu\s*(?:cc|cl|cut|cac|cak|loz|lol|db)+)(?=$|[^\p{L}\p{N}])/iu,

  // Cụm xúc phạm nặng đa âm tiết không trùng từ thường + Công kích trực diện có đại từ/chủ thể ("thg oc cho", "sv oc cu", "ad ngu", "sv lam an nhu cc")
  /(?:^|[^\p{L}\p{N}])(suc\s*vat+|suc\s*sinh+|thieu\s*nang+|bai\s*nao+|khuyet\s*tat\s*nao+|(?:thang|thg|thk|tk|may|lu|bon|tui|sv|server|sever|ad|admin|staff|mod)\s+oc\s*(?:cho|lon|loz|vat|cut|cac|cak|buoi|cu|ku|bo)+|(?:sv|server|sever|ad|admin|staff|mod)\s+(?:ngu|rac\s*(?:vl|vcl|vkl|vai|ruoi)|suc\s*vat|phe\s*vat|an\s*hai|(?:lam\s*an\s*)?nhu\s*(?:cc|cl|cut|db|cak|loz|lol))+(?:\s*(?:vai|vl|vcl|vkl))?|cut\s*me\s*may+|cam\s*me\s*mom+)(?=$|[^\p{L}\p{N}])/iu,

  // Tiếng Anh toxic / chửi thề nặng
  /(?:^|[^\p{L}\p{N}])(kill\s*yourself|kys|motherfucker|fuck\s*you|fuck\s*off|piece\s*of\s*shit|son\s*of\s*a\s*bitch|suck\s*my\s*dick|stfu|retard|bitch\s*ass)(?=$|[^\p{L}\p{N}])/iu,
];

// Kiểm tra thông minh theo ngữ cảnh cho từ không dấu đa nghĩa ("deo" vs "đeo", "ngu" vs "ngủ")
const TARGETED_HOSTILE_DEO_RE = /(?:^|[^\p{L}\p{N}])((?:(?:sv|server|sever|ad|adm|admin|staff|stf|mod|dev)\b[^.!?\n]{0,24}\b(?:deo|ddeo|de0|d30|d3o|dell+|dech)\s+(?:sua|fix|lam|lm|rep|tra\s*loi|duyet|check|giai\s*quyet|xu\s*ly|quan\s*tam|care|mo|on|ban|kick))|(?:(?:deo|ddeo|de0|d30|d3o|dell+|dech)\s+(?:sua|fix|rep|giai\s*quyet|tra\s*loi)\s+(?:sv|server|ticket|loi|lag)))(?=$|[^\p{L}\p{N}])/iu;
const TARGETED_HOSTILE_NGU_RE = /(?:^|[^\p{L}\p{N}])((?:thang|thg|thk|tk)\s+(?:cang\s+)?ngu+|may\s+bi\s+ngu+|m\s+bi\s+ngu+|ngu\s+(?:loz|lol|cak|cc|cl|vcl|vkl|nguc|xuan|dan)+)(?=$|[^\p{L}\p{N}])/iu;

const SERVER_PRICE_SAFE_RE = /(?:^|[^\p{L}\p{N}])(nạp|nap|donate|ủng\s*hộ|ung\s*ho|khuyến\s*mãi|khuyen\s*mai|km|sự\s*kiện|su\s*kien|event|x2|x3|gói|goi|rank|vip|mvp|webshop|web\s*nạp|shop\s*server|cửa\s*hàng|cua\s*hang|mốc\s*nạp|moc\s*nap|ưu\s*đãi|uu\s*dai|giá\s*gói|gia\s*goi|bao\s*nhiêu\s*xu|bao\s*nhieu\s*xu|được\s*bao\s*nhiêu|duoc\s*bao\s*nhieu)(?=$|[^\p{L}\p{N}])/iu;
const P2P_RMT_INTENT_RE = /(?:^|[^\p{L}\p{N}])(bán\s*acc|ban\s*acc|mua\s*acc|pass\s*acc|nhượng\s*acc|nhuong\s*acc|bán\s*đồ|ban\s*do|mua\s*đồ|mua\s*do|gdtt|trung\s*gian|thu\s*mua|cầm\s*đồ|cam\s*do|stk|ib\s*giá|ib\s*gia|chốt\s*giá|chot\s*gia|thanh\s*lý\s*acc|thanh\s*ly\s*acc)(?=$|[^\p{L}\p{N}])/iu;
const SERVER_PROMO_SAFE_RE = SERVER_PRICE_SAFE_RE;
const EXPLICIT_RMT_RE = /(?:^|[^\p{L}\p{N}])((?:bán|ban|mua|pass|nhượng|thanh\s*lý)\s+(?:acc|nick|tài\s*khoản|tai\s*khoan|đồ|do|item|xu|coin|shard|tiền)\b[^.!?\n]{0,40}\b(?:vnđ|vnd|bank|chuyển\s*khoản|chuyen\s*khoan|ck|momo|thẻ\s*cào|the\s*cao|card|tsr|zalopay|atm|tiền\s*mặt|tien\s*mat)|(?:nhận\s*gdtt|giao\s*dịch\s*trung\s*gian\s*vnđ|bán\s*acc\s*\d+\s*k\s*(?:ck|bank|momo|atm|card)))(?=$|[^\p{L}\p{N}])/iu;

export function looksLikeServerPriceChat(raw = '') {
  const normalized = normalizeModerationText(raw);
  if (!normalized || normalized.length < 4) return false;
  return SERVER_PRICE_SAFE_RE.test(normalized) && !P2P_RMT_INTENT_RE.test(normalized);
}

const OFFICIAL_SERVER_MENTION_RE = /(?:^|[^\p{L}\p{N}])(?:is7mc(?:\.(?:net|vn|org|top|xyz|com|io))?|play\.is7mc\.net|mc\.is7mc\.net|sv\.is7mc\.net|store\.is7mc\.net|shop\.is7mc\.net|wiki\.is7mc\.net|is7|sv\s+is7|server\s+is7|cụm\s+(?:skyblock|skyfree|boxpvp|smp|survival|tutien|tu\s*tiên|chunkysmp|ffa))(?=$|[^\p{L}\p{N}])/iu;
const SAFE_OFFICIAL_OR_MEDIA_HOSTS = new Set([
  'is7mc.net', 'www.is7mc.net', 'play.is7mc.net', 'mc.is7mc.net', 'sv.is7mc.net', 'store.is7mc.net', 'shop.is7mc.net', 'wiki.is7mc.net',
  'tenor.com', 'www.tenor.com', 'media.tenor.com', 'c.tenor.com',
  'giphy.com', 'www.giphy.com', 'media.giphy.com', 'i.giphy.com',
  'cdn.discordapp.com', 'cdn.discordapp.net', 'media.discordapp.net', 'discord.com', 'www.discord.com', 'discordapp.com',
  'imgur.com', 'i.imgur.com', 'ibb.co', 'i.ibb.co', 'imgbb.com', 'postimg.cc', 'i.postimg.cc', 'catbox.moe', 'files.catbox.moe',
  'i.redd.it', 'preview.redd.it', 'pbs.twimg.com', 'x.com', 'twitter.com',
  'youtube.com', 'www.youtube.com', 'youtu.be', 'm.youtube.com',
  'tiktok.com', 'www.tiktok.com', 'vt.tiktok.com', 'vm.tiktok.com',
  'facebook.com', 'www.facebook.com', 'fb.watch', 'm.facebook.com',
  'twitch.tv', 'www.twitch.tv', 'clips.twitch.tv', 'medal.tv', 'clips.medal.tv', 'kick.com', 'bilibili.com',
  'github.com', 'gist.github.com', 'modrinth.com', 'www.modrinth.com', 'cdn.modrinth.com',
  'curseforge.com', 'www.curseforge.com', 'minecraft.wiki', 'minecraft.fandom.com', 'minecraft.net', 'www.minecraft.net',
  'optifine.net', 'fabricmc.net', 'minecraftforge.net', 'neoforged.net',
  'lunarclient.com', 'badlion.net', 'featherclient.com', 'labymod.net', 'papermc.io', 'spigotmc.org',
  'namemc.com', 'reddit.com', 'www.reddit.com', 'prnt.sc', 'gyazo.com',
  'streamable.com', 'spotify.com', 'open.spotify.com', 'google.com', 'www.google.com',
]);
const BARE_SERVER_ADDRESS_RE = /(?:^|[\s(,])((?:(?:[a-z0-9-]{1,32}\.)+(?:net|com|vn|org|gg|xyz|io|network)|(?:(?:play|mc|sv|join|hub|ip|smp|sky|box)\.[a-z0-9-]{1,32}\.(?:top|pro|club|fun|mc))|(?:\d{1,3}\.){3}\d{1,3})(?::\d{2,5})?)(?=$|[\s),.!?/])/gi;
const IN_GAME_CURRENCY_HINT_RE = /\b(xu|coin|coins|shard|shards|m\s*xu|k\s*xu|in\s*game|ingame|ah|auction|trade|kho đồ|rương|đảo|island)\b/iu;
const REAL_MONEY_RMT_HINT_RE = /\b(vn[dđ]|bank|chuyển\s*khoản|chuyen\s*khoan|ck|momo|zalopay|atm|stk|thẻ\s*cào|the\s*cao|card|gdtt|trung\s*gian|tiền\s*mặt|tien\s*mat|tiền\s*thật|tien\s*that|bán\s*acc|ban\s*acc|mua\s*acc|pass\s*acc|acc\s*pre)\b/iu;
const BOT_BANTER_CONTENT_RE = /(?:^|[^\p{L}\p{N}])(?:bot\s+(?:phế|phe|ngu|ngáo|ngao|lỗi|loi|nhạy|nhay|ảo|ao|lởm|lom|gà|ga|cùi|cui|khờ|kho|ngốc|ngoc|vô\s*dụng|vo\s*dung|lạ|la)|lật\s*đổ\s*bot|lat\s*do\s*bot|diệt\s*(?:hạ\s*)?bot|diet\s*(?:ha\s*)?bot|phế\s*truất\s*bot|tắt\s*bot|tat\s*bot)(?=$|[^\p{L}\p{N}])/iu;
const BOT_OR_MORSE_REASON_RE = /(?:morse|lật\s*đổ\s*bot|diệt\s*hạ\s*bot|diệt\s*bot|nhóm\s*bot|bot\s+is7mc|mẫu\s*lạm\s*dụng\s*bot|thiếu\s*nghĩa)/iu;
const ADVERTISING_REASON_RE = /(?:quảng\s*cáo|quang\s*cao|quảng\s*bá|quang\s*ba|\bqc\b|rủ\s*rê|server\s*khác|lôi\s*kéo)/iu;
const CASUAL_GAMER_SLANG_RE = /(?:^|[^\p{L}\p{N}])(?:vcl+|vl+|vkl+|vc|vãi(?:\s*chưởng|\s*cả)?|vai+|dm|đm|dcm|cc|cl|má\s*ơi|chết\s*mẹ|chet\s*me|ngáo|ngao|gà|ga|noob|cay|lag|xui|đen|haha+|hihi+|kaka+|kk+|roblox|valorant|liên\s*quân|lien\s*quan|genshin|pubg|free\s*fire|lol|tft|modpack|shader|resource\s*pack)(?=$|[^\p{L}\p{N}])|[=:;][)(vVpPdD3]+/iu;
const SEVERE_PERSONAL_ABUSE_REASON_RE = /(?:đe\s*dọa|de\s*doa|dox|phản\s*động|chính\s*trị|18\+|khiêu\s*dâm|phân\s*biệt|kỳ\s*thị|xúc\s*phạm\s*(?:gia\s*đình|phụ\s*huynh|cha\s*mẹ|chủng\s*tộc|tôn\s*giáo))/iu;

export function isOfficialServerHost(host = '') {
  const clean = String(host || '').toLowerCase().trim();
  return (
    clean === 'is7mc.net'
    || clean.endsWith('.is7mc.net')
    || clean === 'is7mc.vn'
    || clean.endsWith('.is7mc.vn')
    || /^is7mc\.(?:org|top|xyz|com|io)$/.test(clean)
  );
}

export function isSafeOfficialOrMediaHost(host = '') {
  const clean = String(host || '').toLowerCase().trim();
  if (!clean) return false;
  return isOfficialServerHost(clean) || SAFE_OFFICIAL_OR_MEDIA_HOSTS.has(clean);
}

export function looksLikeOfficialServerMention(raw = '') {
  const normalized = normalizeModerationText(raw);
  if (!normalized || normalized.length < 3) return false;
  return OFFICIAL_SERVER_MENTION_RE.test(normalized);
}

export function looksLikeExternalAdOrLink(raw = '', allowedInviteCodes = []) {
  const text = String(raw || '');
  if (!text) return false;
  const allowed = new Set((Array.isArray(allowedInviteCodes) ? allowedInviteCodes : []).map((c) => String(c || '').toLowerCase()));
  const invites = discordInviteCodes(text);
  if (invites.some((code) => !allowed.has(String(code).toLowerCase()))) return true;

  for (const match of text.matchAll(/https?:\/\/([^\s/<>]+)[^\s<>]*/gi)) {
    const host = String(match[1] || '').split(':')[0].toLowerCase();
    if (!host) continue;
    if (!isSafeOfficialOrMediaHost(host)) {
      return true;
    }
  }

  for (const match of text.matchAll(BARE_SERVER_ADDRESS_RE)) {
    const addr = String(match[1] || '').split(':')[0].toLowerCase();
    if (!addr || /^\d+(?:\.\d+)+$/.test(addr) && !addr.includes(':')) {
      // Bỏ qua chuỗi giống version Minecraft như 1.20.4 hoặc 1.21.4 trừ khi là IPv4 có >=4 octet đầy đủ hợp lệ
      if (/^\d{1,3}(?:\.\d{1,3}){2}$/.test(addr)) continue;
      if (/^1\.\d+\.\d+\.\d+$/.test(addr)) continue;
    }
    if (!isSafeOfficialOrMediaHost(addr)) {
      return true;
    }
  }
  return false;
}

export function looksLikeInGameOnlyTrade(raw = '') {
  const normalized = normalizeModerationText(raw);
  if (!normalized) return false;
  if (REAL_MONEY_RMT_HINT_RE.test(normalized)) return false;
  return IN_GAME_CURRENCY_HINT_RE.test(normalized) || /^(?:thu|mua|ban|bán|sell|buy)\s+(?:all|full|đồ|do|item|set|pet|ngoc|ngọc|viên|vien)/iu.test(normalized);
}

export function looksLikeHarmlessBotOrMorseBanter(raw = '', aiReason = '') {
  const normalized = normalizeModerationText(raw);
  if (!normalized) return false;
  if (BOT_BANTER_CONTENT_RE.test(normalized)) return true;
  if (BOT_OR_MORSE_REASON_RE.test(String(aiReason || ''))) return true;
  if (/^[\s.\-/|·•]{4,140}$/.test(String(raw || '').trim())) return true;
  if (ADVERTISING_REASON_RE.test(String(aiReason || '')) && !looksLikeExternalAdOrLink(raw)) return true;
  return false;
}

export function looksLikeCasualGamerSlang(raw = '', aiReason = '') {
  const normalized = normalizeModerationText(raw);
  if (!normalized) return false;
  if (SEVERE_PERSONAL_ABUSE_REASON_RE.test(String(aiReason || ''))) return false;
  return CASUAL_GAMER_SLANG_RE.test(normalized) || CASUAL_GAMER_SLANG_RE.test(String(raw || ''));
}

const PHISHING_DOMAIN_RE = /(?:https?:\/\/)?(?:www\.)?([a-z0-9-]*?(?:discrod|dlscord|dicsord|discord-gift|discordgift|nitro-drop|free-nitro|steamcommunlty|stearncommunity|steamcomminuty|steam-gift|streancommunity|citgamb|beastgames-promo|mrbeast-casino|stake-bonus|roobet-bonus)[a-z0-9.-]*\.[a-z]{2,})/i;
const SCAM_PROMO_TEXT_RE = /(?:^|[^\p{L}\p{N}])(mr\s*beast|mrbeast|beast\s*games|\$2[,.]?500|2[,.]?500\s*\$|\$4[,.]?600|4[,.]?600\s*\$|4[,.]?600\s*usdt|2[,.]?500\s*usdt|citgamb(?:\.com)?|promo\s*code\s*[:=-]?\s*[a-z0-9]{3,}|redeem\s*your\s*promo\s*code|special\s*promo\s*code|10m\s*bonus\s*event|cryptocurrency\s*casino|stake\.com|roobet|bc\.game|elon\s*musk\s*giveaway|free\s*discord\s*nitro|steam\s*gift\s*50\$|claim\s*your\s*bonus|crypto\s*casino)(?=$|[^\p{L}\p{N}])/iu;

const WAR_TAUNT_PATTERNS = [
  /(?:^|[^\p{L}\p{N}])(sủa\s*tiếp|sủa\s*lên|sủa\s*đi|gáy\s*lên|gáy\s*tiếp|gáy\s*đi|mõm\s*à|câm\s*mồm|câm\s*đi|cút\s*đi|cay\s*à|cay\s*cú|khóc\s*tiếp|khóc\s*thuê|tuổi\s*gì|tuổi\s*tôm|ngon\s*vào\s*đây|bố\s*láo|láo\s*toét|rác\s*rưởi|cãi\s*cùn|bố\s*mày|ông\s*nội\s*mày|bà\s*nội\s*mày)(?=$|[^\p{L}\p{N}])/iu,
];

const WAR_TARGET_PRONOUN_RE = /(?:^|[^\p{L}\p{N}])(mày|may|chúng\s*mày|chung\s*may|tụi\s*mày|tui\s*may|thằng\s*này|thk\s*này|con\s*này|thằng\s*kia)(?=$|[^\p{L}\p{N}])|<@!?\d{15,22}>/iu;
const WAR_HOSTILE_VERB_RE = /(?:^|[^\p{L}\p{N}])(ngu+|sủa|sua|gáy|gay|mõm|mom|cay|khóc|khoc|cút|cut|biến|bien|nhục|nhuc|hèn|hen|rác|rac|xàm|xam|láo|lao|câm|cam)(?=$|[^\p{L}\p{N}])/iu;

function replaceHomoglyphs(str = '') {
  return String(str).replace(HOMOGLYPH_RE, (ch) => HOMOGLYPH_MAP[ch] || ch);
}

function collapseDeliberateSpacedSwears(str = '') {
  // Chỉ gom chuỗi >= 4 chữ cái đơn lẻ cách nhau ("d i t m e" -> "ditme")
  // hoặc từ chửi có dấu 3 chữ cái rõ ràng ("c ặ c" -> "cặc", "l ồ n" -> "lồn", "đ é o" -> "đéo", "đ ị t" -> "địt", "ó c" kèm "c h ó"...)
  // để không bao giờ gom nhầm các từ ngắn gõ rời của người chơi bình thường!
  return String(str)
    .replace(/(?:^|\s)(c\s+ặ\s+c|k\s+ặ\s+c|l\s+ồ\s+n|l\s+ồ\s+z|đ\s+é\s+o|đ\s+ị\s+t|s\s+ú\s+c|ó\s+c)(?=$|\s)/giu, (full, seq) => {
      const prefix = full.startsWith(' ') ? ' ' : '';
      return prefix + seq.replace(/\s+/g, '');
    })
    .replace(/(?:^|\s)(\p{L}(?:\s+\p{L}){3,})(?=$|\s)/gu, (full, seq) => {
      const prefix = full.startsWith(' ') ? ' ' : '';
      return prefix + seq.replace(/\s+/g, '');
    });
}

export function foldVietnameseAscii(raw = '') {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd');
}

export function normalizeModerationText(raw = '') {
  return replaceHomoglyphs(
    String(raw || '')
      .replace(INVISIBLE_CHARS_RE, '')
      .normalize('NFKC')
      .toLowerCase()
  )
    .replace(/(.)\1{2,}/gu, '$1$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function deobfuscateModerationText(raw = '') {
  const cleaned = String(raw || '').replace(DISCORD_TOKEN_STRIP_RE, ' ');
  const base = normalizeModerationText(cleaned)
    // Gom các chữ cái đơn lẻ bị chèn dấu ngăn cách (/ : + * ^ . _ - ~) như "c/ặ/c", "đ+ị+t", "l:ồ:n"
    .replace(/(?:^|(?<=\s))(\p{L}(?:\s*[._\-~|+\\/:*^+]+\s*\p{L}){2,})(?=$|\s|[.,!?\]\)])/gu, (seq) =>
      seq.replace(/[\s._\-~|+\\/:*^]+/gu, '')
    )
    // Xóa dấu chấm / gạch / ký tự chèn cố ý giữa chữ cái: c.ặ.c, d_i_t_m_e, l-ồ-n, óc_chó, đ+ị+t
    .replace(/(\p{L})[._\-~|+\\:*^]+(?=\p{L})/gu, '$1')
    // Dọn dấu ngoặc rác dính đầu/cuối từ: "sv óc cu]", "[địt]"
    .replace(/[`[\](){}~|+]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return collapseDeliberateSpacedSwears(base).replace(/\s+/g, ' ').trim();
}

export function buildModerationVariants(raw = '') {
  const strippedRaw = String(raw || '').replace(DISCORD_TOKEN_STRIP_RE, ' ');
  const normalized = normalizeModerationText(strippedRaw);
  if (!normalized) {
    return { accented: [], ascii: [] };
  }
  const deobf = deobfuscateModerationText(strippedRaw);
  const squeezed = deobf.replace(/(\p{L})\1+/gu, '$1');

  const maskBenign = (s) => s.replace(BENIGN_PHRASE_MASK_RE, ' ').replace(/\s+/g, ' ').trim();

  const accentedSet = new Set(
    [normalized, deobf, squeezed]
      .map(maskBenign)
      .filter((s) => s && s.length >= 2)
  );

  // Trước khi bỏ dấu sang ASCII để bắt câu pha trộn dấu ("sv lag thi deo sửa"),
  // thay thế các từ ĐÃ CÓ DẤU TRONG SÁNG ("các", "lợn", "lớn", "buổi", "đeo", "ốc", "đủ", "đi", "dễ", "ngủ", "cũ"...)
  // bằng token an toàn để không bao giờ bị biến thành từ tục không dấu!
  const shieldInnocentAccents = (s) => s.replace(INNOCENT_ACCENTED_WORDS_RE, ' _ ');

  const asciiSet = new Set(
    [normalized, deobf]
      .map(maskBenign)
      .map(shieldInnocentAccents)
      .map((s) => foldVietnameseAscii(s).replace(/(\p{L})\1{2,}/gu, '$1$1').replace(/\s+/g, ' ').trim())
      .filter((s) => s && s.length >= 2)
  );

  return {
    accented: [...accentedSet],
    ascii: [...asciiSet],
  };
}

export function scamEvidence(content) {
  const raw = String(content || '');
  if (!raw) return null;
  const domainMatch = PHISHING_DOMAIN_RE.exec(raw);
  if (domainMatch) {
    return {
      confirmed: true,
      category: 'scam',
      confidence: 0.99,
      severity: 'critical',
      term: domainMatch[1],
      reason: `Phát hiện tên miền giả mạo / lừa đảo Phishing ("${domainMatch[1]}").`,
    };
  }
  const normalized = normalizeModerationText(raw);
  const promoMatch = SCAM_PROMO_TEXT_RE.exec(normalized);
  if (promoMatch) {
    return {
      confirmed: true,
      category: 'scam',
      confidence: 0.97,
      severity: 'critical',
      term: promoMatch[1],
      reason: `Phát hiện nội dung quảng cáo lừa đảo MrBeast / Casino / Phishing ("${promoMatch[1]}").`,
    };
  }
  return null;
}

export function rmtEvidence(content) {
  const normalized = normalizeModerationText(content);
  if (!normalized || normalized.length < 6) return null;
  if (looksLikeServerPriceChat(normalized)) return null;
  const match = EXPLICIT_RMT_RE.exec(normalized);
  if (!match) return null;
  return {
    confirmed: true,
    category: 'rmt',
    confidence: 0.94,
    severity: 'high',
    term: match[1],
    reason: `Phát hiện hành vi gạ giao dịch / mua bán bằng tiền thật (RMT/VNĐ) trái phép ("${match[1]}").`,
  };
}

export function escapeRegex(str = '') {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const keywordRegexCache = new Map();
function getKeywordRegex(kw) {
  let cached = keywordRegexCache.get(kw);
  if (cached) return cached;
  if (keywordRegexCache.size >= 500) {
    const oldestKey = keywordRegexCache.keys().next().value;
    if (oldestKey !== undefined) keywordRegexCache.delete(oldestKey);
  }
  cached = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegex(kw)}(?=$|[^\\p{L}\\p{N}])`, 'iu');
  keywordRegexCache.set(kw, cached);
  return cached;
}

export function toxicEvidence(content, config = {}) {
  const rawStr = String(content || '');
  if (!rawStr || rawStr.trim().length < 2) return null;

  // 0A. Kiểm tra từ tục viết RÕ RÀNG trực tiếp (không homoglyph, không ký tự ẩn, không che/cắt ghép):
  // Chỉ những trường hợp này mới đánh dấu countsForStrike = true để tính lượt Auto-Timeout.
  const hasCharTrick = HAS_HOMOGLYPH_RE.test(rawStr) || HAS_INVISIBLE_CHAR_RE.test(rawStr);
  const keywords = Array.isArray(config?.blockedKeywords) ? config.blockedKeywords : [];

  if (!hasCharTrick) {
    const directMasked = rawStr
      .replace(DISCORD_TOKEN_STRIP_RE, ' ')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()
      .replace(BENIGN_PHRASE_MASK_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const directSqueezed = directMasked.replace(/(\p{L})\1+/gu, '$1');

    if (directMasked) {
      for (const rawKw of keywords) {
        const kw = String(rawKw || '').toLowerCase().trim();
        if (kw.length < 2) continue;
        const re = getKeywordRegex(kw);
        if (re.test(directMasked) || re.test(directSqueezed)) {
          return {
            confirmed: true,
            category: 'toxic',
            confidence: 0.98,
            severity: 'high',
            term: kw,
            evasion: false,
            countsForStrike: true,
            reason: `Ngôn từ vi phạm bộ lọc từ khóa kênh chat ("${kw}").`,
          };
        }
      }

      for (const variant of [directMasked, directSqueezed]) {
        for (const pattern of EXPLICIT_CLEAR_TOXIC_PATTERNS) {
          const match = pattern.exec(variant);
          if (match) {
            return {
              confirmed: true,
              category: 'toxic',
              confidence: 0.98,
              severity: 'high',
              term: match[1],
              evasion: false,
              countsForStrike: true,
              reason: `Phát hiện ngôn từ công kích / toxic nặng trong kênh chat ("${match[1]}").`,
            };
          }
        }
      }
    }
  }

  // 0B. Cố tình lách luật bằng dấu sao / ký tự số Leetspeak (c*c, c4c, l0n, l0z, d1tme, đ*o...)
  // -> Chỉ xóa & nhắc nhở nhẹ nhàng, KHÔNG tính lượt timeout (countsForStrike: false).
  const preNormalized = replaceHomoglyphs(
    rawStr.replace(DISCORD_TOKEN_STRIP_RE, ' ').replace(INVISIBLE_CHARS_RE, '').normalize('NFKC').toLowerCase()
  );
  for (const pattern of OBVIOUS_OBFUSCATION_PATTERNS) {
    const match = pattern.exec(preNormalized);
    if (match) {
      return {
        confirmed: true,
        category: 'toxic',
        confidence: 0.97,
        severity: 'high',
        term: match[1],
        evasion: true,
        countsForStrike: false,
        reason: `Phát hiện ngôn từ tục tĩu cố tình che ký tự / lách luật ("${match[1]}").`,
      };
    }
  }

  const { accented, ascii } = buildModerationVariants(rawStr);
  if (!accented.length && !ascii.length) return null;

  // 1. Từ khóa cấm tùy chỉnh khớp sau khi giải mã lách luật -> xóa & nhắc nhẹ
  for (const rawKw of keywords) {
    const kw = String(rawKw || '').toLowerCase().trim();
    if (kw.length < 2) continue;
    const re = getKeywordRegex(kw);
    if (accented.some((text) => re.test(text))) {
      return {
        confirmed: true,
        category: 'toxic',
        confidence: 0.98,
        severity: 'high',
        term: kw,
        evasion: true,
        countsForStrike: false,
        reason: `Ngôn từ lách bộ lọc từ khóa kênh chat ("${kw}").`,
      };
    }
  }

  // 2. Đối chiếu bộ mẫu Toxic CÓ DẤU qua khử lách/viết tắt ("c/ặ/c", "sv óc  cu]", "đm", "lồz"...)
  for (const text of accented) {
    for (const pattern of ACCENTED_TOXIC_PATTERNS) {
      const match = pattern.exec(text);
      if (match) {
        return {
          confirmed: true,
          category: 'toxic',
          confidence: 0.97,
          severity: 'high',
          term: match[1],
          evasion: true,
          countsForStrike: false,
          reason: `Phát hiện ngôn từ công kích / viết tắt lách luật ("${match[1]}").`,
        };
      }
    }
  }

  // 3. Đối chiếu thông minh cho chat KHÔNG DẤU / THIẾU DẤU -> xóa & nhắc nhẹ, không cộng lượt timeout
  const fullPlainAscii = foldVietnameseAscii(normalizedOrEmpty(accented[0]));
  const hasWearableContext = WEARABLE_OR_BENIGN_DEO_CONTEXT_RE.test(fullPlainAscii);
  const hasSleepContext = SLEEP_BENIGN_CONTEXT_RE.test(fullPlainAscii);

  for (const text of ascii) {
    for (const pattern of UNAMBIGUOUS_UNACCENTED_TOXIC_PATTERNS) {
      const match = pattern.exec(text);
      if (match) {
        const matchedTerm = match[1] || match[0].trim();
        return {
          confirmed: true,
          category: 'toxic',
          confidence: 0.96,
          severity: 'high',
          term: matchedTerm,
          evasion: true,
          countsForStrike: false,
          reason: `Phát hiện ngôn từ công kích / chửi thề không dấu hoặc lách luật ("${matchedTerm}").`,
        };
      }
    }

    // Kiểm tra ngữ cảnh thông minh cho chữ "deo" không dấu (chỉ bắt khi công kích sv/ad như "sv lag thi deo sửa" và không có ngữ cảnh đeo đồ)
    if (!hasWearableContext) {
      const deoMatch = TARGETED_HOSTILE_DEO_RE.exec(text);
      if (deoMatch) {
        return {
          confirmed: true,
          category: 'toxic',
          confidence: 0.95,
          severity: 'high',
          term: deoMatch[1],
          evasion: true,
          countsForStrike: false,
          reason: `Phát hiện ngôn từ thiếu tôn trọng / công kích trực tiếp ("${deoMatch[1]}").`,
        };
      }
    }

    // Kiểm tra ngữ cảnh thông minh cho chữ "ngu" không dấu (loại trừ hoàn toàn ngữ cảnh đi ngủ / buồn ngủ)
    if (!hasSleepContext) {
      const nguMatch = TARGETED_HOSTILE_NGU_RE.exec(text);
      if (nguMatch) {
        return {
          confirmed: true,
          category: 'toxic',
          confidence: 0.95,
          severity: 'high',
          term: nguMatch[1],
          evasion: true,
          countsForStrike: false,
          reason: `Phát hiện ngôn từ công kích cá nhân ("${nguMatch[1]}").`,
        };
      }
    }
  }

  // 4. Khiêu khích cá nhân trực tiếp (chỉ xóa nhắc nhở nhẹ)
  const hasDirectTarget = WAR_TARGET_PRONOUN_RE.test(rawStr) || accented.some((t) => WAR_TARGET_PRONOUN_RE.test(t));
  if (hasDirectTarget) {
    for (const text of accented) {
      for (const pattern of WAR_TAUNT_PATTERNS) {
        const match = pattern.exec(text);
        if (match) {
          return {
            confirmed: true,
            category: 'toxic',
            confidence: 0.91,
            severity: 'medium',
            term: match[1],
            evasion: true,
            countsForStrike: false,
            reason: `Phát hiện ngôn từ khiêu khích / công kích trực tiếp thành viên khác ("${match[1]}").`,
          };
        }
      }
    }
  }

  // 5. Đối chiếu các mẫu toxic độ tin cậy cao do SkyBotNet AI Watchdog tự học được (nhân từ: chỉ xóa + nhắc nhẹ)
  const learnedPatterns = Array.isArray(config?.learnedPatterns) ? config.learnedPatterns : [];
  for (const entry of learnedPatterns) {
    if (!entry || entry.category !== 'toxic' || Number(entry.confidence) < 0.92) continue;
    const pat = String(entry.pattern || '').toLowerCase().trim();
    if (!isSafeLearnedPattern(pat, entry.category, entry.confidence)) continue;
    const re = getKeywordRegex(pat);
    if (accented.some((text) => re.test(text))) {
      return {
        confirmed: true,
        category: 'toxic',
        confidence: 0.92,
        severity: 'medium',
        term: pat,
        evasion: true,
        countsForStrike: false,
        reason: `Phát hiện ngôn từ công kích khớp mẫu AI Watchdog đã học ("${pat}").`,
      };
    }
  }

  return null;
}

function normalizedOrEmpty(str) {
  return typeof str === 'string' ? str : '';
}

export function hasWarSignal(content, config = {}) {
  const rawStr = String(content || '');
  const normalized = normalizeModerationText(rawStr);
  if (!normalized || normalized.length < 3) return false;
  if (toxicEvidence(rawStr, config)) return true;
  for (const pattern of WAR_TAUNT_PATTERNS) {
    if (pattern.test(normalized)) return true;
  }
  if ((WAR_TARGET_PRONOUN_RE.test(rawStr) || WAR_TARGET_PRONOUN_RE.test(normalized)) && WAR_HOSTILE_VERB_RE.test(normalized)) {
    return true;
  }
  return false;
}

export function warEvidence(channelHistory = [], now = Date.now(), config = {}) {
  if (!Array.isArray(channelHistory) || channelHistory.length < 3) return [];
  const windowMs = 60_000;
  const recent = channelHistory.filter((m) => m && m.content && Number.isFinite(m.at) && now - m.at <= windowMs && m.at <= now);
  if (recent.length < 3) return [];

  const latest = recent.at(-1);
  if (!latest || !hasWarSignal(latest.content, config)) return [];

  const conflictRows = recent.filter((m) => hasWarSignal(m.content, config));
  const threshold = Math.max(3, Number(config?.warTriggerCount) || 4);
  const distinctUsers = new Set(conflictRows.map((m) => m.userId).filter(Boolean));

  // Kịch bản 1: Nhiều người lời qua tiếng lại gây war trong kênh livechat (>= 2 người và >= threshold tin nhắn căng thẳng)
  if (distinctUsers.size >= 2 && conflictRows.length >= threshold) {
    return conflictRows.slice(-15);
  }

  // Kịch bản 2: 1 người liên tục khiêu khích / chửi bới dồn dập (>= 3 tin nhắn căng thẳng trong 45s)
  if (latest.userId) {
    const soloHostile = conflictRows.filter((m) => m.userId === latest.userId && now - m.at <= 45_000);
    if (soloHostile.length >= 3) {
      return soloHostile.slice(-10);
    }
  }

  return [];
}
