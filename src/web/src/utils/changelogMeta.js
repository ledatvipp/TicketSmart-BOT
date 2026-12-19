// Hằng số + hàm tiện ích cho tính năng Nhật ký cập nhật (changelog).

export const CATEGORIES = {
  FEATURE: { label: 'Tính năng', badge: 'badge-green', icon: 'rocket_launch' },
  BUGFIX: { label: 'Sửa lỗi', badge: 'badge-red', icon: 'bug_report' },
  IMPROVEMENT: { label: 'Cải tiến', badge: 'badge-orange', icon: 'bolt' },
  GENERAL: { label: 'Chung', badge: 'badge-gray', icon: 'article' },
};

export const STATUSES = {
  DRAFT: { label: 'Bản nháp', badge: 'badge-yellow' },
  PUBLISHED: { label: 'Đã xuất bản', badge: 'badge-green' },
  ARCHIVED: { label: 'Lưu trữ', badge: 'badge-gray' },
};

export const CATEGORY_FILTERS = [
  { value: 'ALL', label: 'Tất cả' },
  ...Object.entries(CATEGORIES).map(([value, meta]) => ({ value, label: meta.label })),
];
export const STATUS_FILTERS = [
  { value: 'ALL', label: 'Mọi trạng thái' },
  ...Object.entries(STATUSES).map(([value, meta]) => ({ value, label: meta.label })),
];

export const categoryMeta = (value) => CATEGORIES[value] || CATEGORIES.GENERAL;
export const statusMeta = (value) => STATUSES[value] || { label: value || '—', badge: 'badge-gray' };

const MAX_TAGS = 20;

/** tags lưu trong DB là chuỗi JSON mảng (có thể là CSV hoặc rỗng): parse an toàn, luôn trả mảng chuỗi. */
export function parseTags(raw) {
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      list = Array.isArray(parsed) ? parsed : [];
    } catch {
      list = raw.split(',');
    }
  }
  return [...new Set(list.map((tag) => String(tag ?? '').trim()).filter(Boolean))].slice(0, MAX_TAGS);
}

/** Chuỗi CSV nhập tay -> mảng tag (loại trùng, rỗng). */
export const csvToTags = (text) => parseTags(String(text ?? '').split(','));
export const tagsToCsv = (raw) => parseTags(raw).join(', ');

export { isDiscordId } from './meetingMeta.js';
