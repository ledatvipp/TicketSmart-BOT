import { createSafeRouter } from '../security/router.js';
import { getAuditLog, getAuditLogById } from '../controllers/auditController.js';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../security/policy.js';

const router = createSafeRouter();
router.get('/', requireAuth, requirePermission('audit.view'), getAuditLog);
router.get('/:id', requireAuth, requirePermission('audit.view'), getAuditLogById);

export default router;
