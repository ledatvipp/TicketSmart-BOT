/**
 * Bậc danh hiệu Level Chat. Tách riêng khỏi chatLevelService để module vẽ card
 * (chạy trong bot/worker) dùng được mà không kéo theo Prisma.
 */
export const RANK_TIERS = Object.freeze([
  { key: 'bronze', name: 'Đồng', emoji: '🟤', minLevel: 0, maxLevel: 4, color: '#A0522D' },
  { key: 'silver', name: 'Bạc', emoji: '⚪', minLevel: 5, maxLevel: 14, color: '#C0C0C0' },
  { key: 'gold', name: 'Vàng', emoji: '🟡', minLevel: 15, maxLevel: 29, color: '#FFD700' },
  { key: 'platinum', name: 'Bạch Kim', emoji: '💠', minLevel: 30, maxLevel: 49, color: '#00FFFF' },
  { key: 'diamond', name: 'Kim Cương', emoji: '💎', minLevel: 50, maxLevel: 74, color: '#1E90FF' },
  { key: 'legend', name: 'Huyền Thoại', emoji: '👑', minLevel: 75, maxLevel: Infinity, color: '#FF4500' },
]);

export function getRankTier(level) {
  const safeLevel = Math.max(0, Number(level) || 0);
  for (let i = RANK_TIERS.length - 1; i >= 0; i -= 1) {
    if (safeLevel >= RANK_TIERS[i].minLevel) {
      return RANK_TIERS[i];
    }
  }
  return RANK_TIERS[0];
}
