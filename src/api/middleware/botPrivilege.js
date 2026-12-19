// Thao tác đặc quyền (quản lý staff/phân quyền) do bot thực hiện phải đi kèm xác nhận rằng
// người dùng Discord ra lệnh là Administrator (bot tự kiểm tra rồi gửi X-Bot-Actor.isAdmin=true).
// Nhờ vậy, một bot secret bị lộ cũng không đủ để tự tạo ADMIN nếu kẻ tấn công không biết cơ chế actor.
import { reportSecurityEvent } from '../../lib/securityEvents.js';

export function createBotPrivilegeGuard({ report = reportSecurityEvent } = {}) {
  return function requireBotAdminClaim(req, res, next) {
    if (req.authKind !== 'bot') return next();
    const actor = req.user || {};
    const hasHumanActor = actor.discordId && actor.discordId !== 'bot';
    if (actor.claimedAdmin === true && hasHumanActor) return next();
    report({
      type: 'bot_auth.privilege_denied',
      req,
      actorId: hasHumanActor ? actor.discordId : null,
      metadata: { method: req.method, reason: hasHumanActor ? 'actor_not_admin' : 'missing_actor' },
    });
    return res.status(403).json({
      success: false,
      message: 'Thao tác quản trị cần xác nhận Administrator Discord từ người ra lệnh',
      code: 'BOT_ADMIN_CLAIM_REQUIRED',
    });
  };
}

export const requireBotAdminClaim = createBotPrivilegeGuard();
