import { createSafeRouter } from '../security/router.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireAdmin } from '../middleware/auth.js';
import {
  getCommunityOverview,
  listSuggestions,
  createSuggestion,
  voteSuggestion,
  reviewSuggestion,
  deleteSuggestion,
  publishSuggestionPanel,
  listGiftcodes,
  createGiftcode,
  updateGiftcode,
  broadcastGiftcode,
  redeemGiftcode,
  deleteGiftcode,
  listGiveaways,
  createGiveaway,
  enterGiveaway,
  getGiveawayParticipants,
  drawGiveawayWinners,
  rerollGiveawayWinners,
  processDueGiveaways,
  deleteGiveaway,
  listModBlacklist,
  lookupModBlacklist,
  getModRulesPayload,
  getModFilterPayload,
  createOrUpdateModEntry,
  updateModEntryById,
  deleteModEntryById,
  resetModBlacklistDefaults,
  updateModBlacklistPanel,
  publishModBlacklistPanel,
} from '../controllers/communityController.js';

const router = createSafeRouter();

// Tổng quan thống kê Góp ý, Giftcode, Giveaway & Mod Blacklist
router.get('/overview', botOrAuth, getCommunityOverview);

// Hệ thống Phản hồi & Góp ý (Suggestion & Bug Report Forum)
router.post('/suggestions/publish-panel', botOrAuth, requireAdmin, publishSuggestionPanel);
router.get('/suggestions', botOrAuth, listSuggestions);
router.post('/suggestions', botOrAuth, createSuggestion);
router.post('/suggestions/:id/vote', botOrAuth, voteSuggestion);
router.post('/suggestions/:id/review', botOrAuth, requireAdmin, reviewSuggestion);
router.delete('/suggestions/:id', botOrAuth, requireAdmin, deleteSuggestion);

// Trung tâm Sự kiện & Giftcode / Drop Code
router.post('/giftcodes/redeem', botOrAuth, redeemGiftcode);
router.get('/giftcodes', botOrAuth, listGiftcodes);
router.post('/giftcodes', botOrAuth, requireAdmin, createGiftcode);
router.patch('/giftcodes/:id', botOrAuth, requireAdmin, updateGiftcode);
router.post('/giftcodes/:id/broadcast', botOrAuth, requireAdmin, broadcastGiftcode);
router.delete('/giftcodes/:id', botOrAuth, requireAdmin, deleteGiftcode);

// Hệ thống Giveaway Cộng đồng (1-Click Entry, Countdown, Auto-Draw, Reroll)
router.post('/giveaways/tick-due', botOrAuth, processDueGiveaways);
router.get('/giveaways', botOrAuth, listGiveaways);
router.post('/giveaways', botOrAuth, requireAdmin, createGiveaway);
router.get('/giveaways/:id/participants', botOrAuth, getGiveawayParticipants);
router.post('/giveaways/:id/enter', botOrAuth, enterGiveaway);
router.post('/giveaways/:id/draw', botOrAuth, requireAdmin, drawGiveawayWinners);
router.post('/giveaways/:id/reroll', botOrAuth, requireAdmin, rerollGiveawayWinners);
router.delete('/giveaways/:id', botOrAuth, requireAdmin, deleteGiveaway);

// Hệ thống Mod Cấm & Tra Cứu Mod (Discord Components V2 - Nút liền trong khung)
router.get('/mod-blacklist', botOrAuth, listModBlacklist);
router.get('/mod-blacklist/lookup', botOrAuth, lookupModBlacklist);
router.post('/mod-blacklist/lookup', botOrAuth, lookupModBlacklist);
router.get('/mod-blacklist/rules', botOrAuth, getModRulesPayload);
router.get('/mod-blacklist/filter/:status', botOrAuth, getModFilterPayload);
router.post('/mod-blacklist/entries', botOrAuth, requireAdmin, createOrUpdateModEntry);
router.patch('/mod-blacklist/entries/:id', botOrAuth, requireAdmin, updateModEntryById);
router.delete('/mod-blacklist/entries/:id', botOrAuth, requireAdmin, deleteModEntryById);
router.post('/mod-blacklist/reset-defaults', botOrAuth, requireAdmin, resetModBlacklistDefaults);
router.put('/mod-blacklist/panel', botOrAuth, requireAdmin, updateModBlacklistPanel);
router.post('/mod-blacklist/publish', botOrAuth, requireAdmin, publishModBlacklistPanel);

export default router;
