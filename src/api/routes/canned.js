import { createSafeRouter } from '../security/router.js';
import { listCanned, createCanned, updateCanned, deleteCanned, lookupCanned } from '../controllers/cannedController.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireBotSecret } from '../middleware/botAuth.js';
import { requireBotAdminClaim } from '../middleware/botPrivilege.js';
import { requirePermissionOrBot } from '../security/policy.js';

const router = createSafeRouter();
router.get('/lookup/:shortcut', requireBotSecret, lookupCanned);
router.get('/', botOrAuth, requirePermissionOrBot('canned.view'), listCanned);
router.post('/', botOrAuth, requirePermissionOrBot('canned.manage'), requireBotAdminClaim, createCanned);
router.put('/:id', botOrAuth, requirePermissionOrBot('canned.manage'), requireBotAdminClaim, updateCanned);
router.delete('/:id', botOrAuth, requirePermissionOrBot('canned.manage'), requireBotAdminClaim, deleteCanned);
export default router;
