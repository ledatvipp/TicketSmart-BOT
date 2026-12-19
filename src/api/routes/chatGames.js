import { createSafeRouter } from '../security/router.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requirePermissionOrBot } from '../security/policy.js';
import { getChatGameLeaderboard, getChatGameProfile, updateChatGamesConfig } from '../controllers/chatGameController.js';

const router = createSafeRouter();
router.get('/leaderboard', botOrAuth, requirePermissionOrBot('config.manage'), getChatGameLeaderboard);
router.get('/profiles/:userId', botOrAuth, requirePermissionOrBot('config.manage'), getChatGameProfile);
router.patch('/config', botOrAuth, requirePermissionOrBot('config.manage'), updateChatGamesConfig);

export default router;
