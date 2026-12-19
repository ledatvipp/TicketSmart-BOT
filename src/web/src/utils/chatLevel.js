// Hằng số hiển thị cho Level Chat. Bậc danh hiệu phản chiếu src/services/chatLevelTiers.js
// (backend) — chỉ giữ phần cần cho UI; API /overview trả thêm số lượng theo bậc.
export const RANK_TIERS = Object.freeze([
  { key: 'bronze', name: 'Đồng', minLevel: 0, color: '#c47a45' },
  { key: 'silver', name: 'Bạc', minLevel: 5, color: '#c0c6d0' },
  { key: 'gold', name: 'Vàng', minLevel: 15, color: '#ffd24a' },
  { key: 'platinum', name: 'Bạch Kim', minLevel: 30, color: '#4fe3e3' },
  { key: 'diamond', name: 'Kim Cương', minLevel: 50, color: '#4aa3ff' },
  { key: 'legend', name: 'Huyền Thoại', minLevel: 75, color: '#ff6a3d' },
]);

export function tierForLevel(level) {
  const safe = Math.max(0, Number(level) || 0);
  for (let i = RANK_TIERS.length - 1; i >= 0; i -= 1) {
    if (safe >= RANK_TIERS[i].minLevel) return RANK_TIERS[i];
  }
  return RANK_TIERS[0];
}

export const MEDAL_COLORS = Object.freeze({ 1: '#ffd24a', 2: '#c0c6d0', 3: '#c47a45' });

export const GRANT_STATUS_META = Object.freeze({
  PENDING: { label: 'Chờ giao', badge: 'badge-yellow' },
  LEASED: { label: 'Đang giao', badge: 'badge-brand' },
  DEFERRED: { label: 'Hoãn', badge: 'badge-orange' },
  COMPLETED: { label: 'Hoàn tất', badge: 'badge-green' },
  FAILED: { label: 'Thất bại', badge: 'badge-red' },
});

export const GRANT_STATUS_FILTERS = Object.freeze([
  { value: '', label: 'Tất cả trạng thái' },
  ...Object.entries(GRANT_STATUS_META).map(([value, meta]) => ({ value, label: meta.label })),
]);

export const SETUP_REMEDIATION = Object.freeze({
  enable_chat_levels: { icon: 'toggle_on', text: 'Bật Level Chat trong cấu hình guild.' },
  add_allowed_channel: { icon: 'tag', text: 'Thêm ít nhất một kênh được phép tính XP.' },
  connect_minecraft_service: { icon: 'cable', text: 'Chưa thấy plugin Minecraft kết nối — phần thưởng sẽ được giữ lại cho đến khi plugin hoạt động.' },
  retry_failed_rewards: { icon: 'replay', text: 'Có phần thưởng giao thất bại — thử lại ở tab "Phần thưởng".' },
});

/** Phần trăm tiến độ lên cấp (0–100), an toàn với dữ liệu thiếu. */
export function levelProgressPercent(profile) {
  const need = Number(profile?.experienceForNextLevel) || 0;
  if (need <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(((Number(profile?.experience) || 0) / need) * 100)));
}
