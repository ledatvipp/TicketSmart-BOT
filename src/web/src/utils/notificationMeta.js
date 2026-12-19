// Icon/màu theo loại và danh mục thông báo — dùng chung cho chuông và trang Hộp thông báo.
export const TYPE_META = Object.freeze({
  info: { icon: 'info', tone: 'info' },
  success: { icon: 'check_circle', tone: 'ok' },
  warning: { icon: 'warning', tone: 'warn' },
  error: { icon: 'error', tone: 'danger' },
});

export const CATEGORY_META = Object.freeze({
  security: { label: 'Bảo mật', icon: 'shield' },
  system: { label: 'Hệ thống', icon: 'dns' },
});

export function typeMeta(type) {
  return TYPE_META[type] || TYPE_META.info;
}

export function categoryMeta(category) {
  return CATEGORY_META[category] || { label: category || 'Khác', icon: 'notifications' };
}
