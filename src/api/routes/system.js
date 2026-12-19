import { createSafeRouter } from '../security/router.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireBotSecret } from '../middleware/botAuth.js';
import { requireBotAdminClaim } from '../middleware/botPrivilege.js';
import { getSystemStatus, postBotHeartbeat, getSystemTelemetry } from '../controllers/systemController.js';

const router = createSafeRouter();
router.get('/status', botOrAuth, requireAdmin, requireBotAdminClaim, getSystemStatus);
router.get('/telemetry', requireAuth, requireAdmin, getSystemTelemetry);
router.post('/heartbeat', requireBotSecret, postBotHeartbeat);

export default router;
