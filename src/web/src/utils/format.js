// Hàm định dạng dùng chung cho các trang vận hành/bảo mật (tiếng Việt).

const rtf = typeof Intl !== 'undefined' && Intl.RelativeTimeFormat
  ? new Intl.RelativeTimeFormat('vi', { numeric: 'auto' })
  : null;

const RELATIVE_UNITS = [
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
  ['second', 1],
];

/** "5 phút trước", "hôm qua"... Giá trị không hợp lệ trả về dấu gạch. */
export function formatRelative(value, now = Date.now()) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return '—';
  const diffSeconds = Math.round((time - now) / 1000);
  const abs = Math.abs(diffSeconds);
  if (abs < 5) return 'vừa xong';
  if (abs >= 7 * 86_400) return formatDateTime(time);
  for (const [unit, size] of RELATIVE_UNITS) {
    if (abs >= size || unit === 'second') {
      const amount = Math.trunc(diffSeconds / size);
      return rtf ? rtf.format(amount, unit) : `${Math.abs(amount)} ${unit} trước`;
    }
  }
  return '—';
}

export function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('vi-VN', { hour12: false, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; }
  return `${size >= 100 || index === 0 ? Math.round(size) : size.toFixed(1)} ${units[index]}`;
}

/** 93784 => "1 ngày 2 giờ" (tối đa hai đơn vị lớn nhất). */
export function formatDuration(seconds) {
  const total = Math.floor(Number(seconds));
  if (!Number.isFinite(total) || total < 0) return '—';
  const parts = [
    [Math.floor(total / 86_400), 'ngày'],
    [Math.floor((total % 86_400) / 3_600), 'giờ'],
    [Math.floor((total % 3_600) / 60), 'phút'],
    [total % 60, 'giây'],
  ].filter(([amount]) => amount > 0);
  if (!parts.length) return '0 giây';
  return parts.slice(0, 2).map(([amount, unit]) => `${amount} ${unit}`).join(' ');
}

export function formatNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString('vi-VN') : '—';
}

/** Chuyển % sử dụng thành mức độ để tô màu: ok < 70 <= warn < 90 <= danger. */
export function usageLevel(percent) {
  const value = Number(percent);
  if (!Number.isFinite(value)) return 'ok';
  if (value >= 90) return 'danger';
  if (value >= 70) return 'warn';
  return 'ok';
}

/** 100000 => "100.000 ₫". Giá trị không hợp lệ trả về dấu gạch. */
export function formatCurrencyVnd(value) {
  const number = Number(value);
  return Number.isFinite(number) ? `${number.toLocaleString('vi-VN')} ₫` : '—';
}
