import { createSafeRouter } from '../security/router.js';
import {
  getOverview, getChart, getByOption,
  getHeatmap, getTopRequesters, getDistribution, getTagCloud, getMoveAnalytics, exportMoveCsv, exportCsv,
  getSlaStats,
} from '../controllers/statsController.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requirePermissionOrBot } from '../security/policy.js';

const router = createSafeRouter();
router.use(botOrAuth, requirePermissionOrBot('analytics.view'));
router.get('/overview', getOverview);
router.get('/sla', getSlaStats);
router.get('/chart', getChart);
router.get('/by-option', getByOption);
router.get('/heatmap', getHeatmap);
router.get('/top-requesters', getTopRequesters);
router.get('/distribution', getDistribution);
router.get('/tag-cloud', getTagCloud);
router.get('/moves', getMoveAnalytics);
router.get('/moves/export.csv', requirePermissionOrBot('analytics.export'), exportMoveCsv);
router.get('/export.csv', requirePermissionOrBot('analytics.export'), exportCsv);
export default router;
