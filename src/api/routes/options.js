// Router quản lý options
import { createSafeRouter } from '../security/router.js';
import {
  getOptions,
  getOptionById,
  createOption,
  updateOption,
  deleteOption,
  toggleOption,
} from '../controllers/optionController.js';
import { requireAdmin } from '../middleware/auth.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireBotAdminClaim } from '../middleware/botPrivilege.js';
import { requirePermissionOrBot } from '../security/policy.js';

const router = createSafeRouter();

// GET /api/options — Danh sách options (dashboard hoặc bot đã xác thực)
router.get('/', botOrAuth, requirePermissionOrBot('ticket.view'), getOptions);

// GET /api/options/:id — Chi tiết option
router.get('/:id', botOrAuth, requirePermissionOrBot('ticket.view'), getOptionById);

// POST /api/options — Tạo option mới (yêu cầu ADMIN hoặc Bot xác nhận Admin Discord)
router.post('/', botOrAuth, requireAdmin, requireBotAdminClaim, createOption);

// PUT /api/options/:id — Cập nhật option
router.put('/:id', botOrAuth, requireAdmin, requireBotAdminClaim, updateOption);

// DELETE /api/options/:id — Xóa option
router.delete('/:id', botOrAuth, requireAdmin, requireBotAdminClaim, deleteOption);

// PATCH /api/options/:id/toggle — Toggle active/inactive
router.patch('/:id/toggle', botOrAuth, requireAdmin, requireBotAdminClaim, toggleOption);

export default router;
