// Router quản lý staff
import { createSafeRouter } from '../security/router.js';
import {
  getStaff,
  addStaff,
  updateStaffRole,
  deleteStaff,
  getLeaderboard,
  getStaffInfo,
  getStaffMetrics,
} from '../controllers/staffController.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireBotAdminClaim } from '../middleware/botPrivilege.js';
import { requirePermission, requirePermissionOrBot } from '../security/policy.js';

const router = createSafeRouter();

// Đặt trước /:discordId để tránh conflict routing
router.get('/metrics', botOrAuth, requirePermissionOrBot('analytics.view'), getStaffMetrics);
router.get('/leaderboard', requireAuth, requirePermission('analytics.view'), getLeaderboard);
router.get('/', botOrAuth, requireAdmin, getStaff);

// Cả web + bot (botOrAuth). Với bot, mọi thao tác GHI cần xác nhận Administrator của người ra lệnh.
router.post('/', botOrAuth, requireAdmin, requireBotAdminClaim, addStaff);
router.patch('/:discordId/role', botOrAuth, requireAdmin, requireBotAdminClaim, updateStaffRole);
router.delete('/:discordId', botOrAuth, requireAdmin, requireBotAdminClaim, deleteStaff);

// Info chi tiết 1 staff
router.get('/:discordId', botOrAuth, requireAdmin, getStaffInfo);

export default router;
