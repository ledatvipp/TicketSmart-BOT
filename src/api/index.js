import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { existsSync } from 'fs';
import { initDb, closeDb, prisma } from '../lib/db.js';
import { validateEnv } from '../lib/env.js';
import { attachSocket } from '../lib/realtime.js';
import { startWebhookWorker, stopWebhookWorker } from '../lib/webhooks.js';
import { startTicketLearningWorker, stopTicketLearningWorker } from '../smartlearn/ticket-learning-worker.js';
import { ensureDefaultClusters } from '../clusters/clusterBootstrap.js';
import { getLoginConfig } from './controllers/authController.js';
import { isValidBotRequest } from './middleware/botAuth.js';
import { botSecretGuard } from './middleware/botSecretGuard.js';
import {
  requestContext, securityHeaders, noStoreApi, createOriginGuard, createHostGuard, configureTrustProxy, apiErrorHandler,
} from './middleware/security.js';
import { reportSecurityEvent } from '../lib/securityEvents.js';
import { startMetricsSampler, stopMetricsSampler } from '../lib/systemMetrics.js';
import { startHousekeeping, stopHousekeeping } from '../lib/housekeeping.js';
import { performHealthCheck } from '../lib/healthCheck.js';
import { ensureModBlacklistInitialized } from '../services/modBlacklistService.js';
import { buildStaffReplyLookupWhere } from '../services/autoActionPolicy.js';
import { cleanupSyntheticTestChangelogs } from './controllers/changelogsController.js';
import { supportIds, syncChannelWithSibling } from '../intelligence/support-config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_DIST = join(__dirname, '../web/dist');

import authRouter from './routes/auth.js';
import optionsRouter from './routes/options.js';
import ticketsRouter from './routes/tickets.js';
import staffRouter from './routes/staff.js';
import statsRouter from './routes/stats.js';
import configRouter from './routes/config.js';
import auditRouter from './routes/audit.js';
import messagesRouter from './routes/messages.js';
import cannedRouter from './routes/canned.js';
import ratingsRouter from './routes/ratings.js';
import faqsRouter from './routes/faqs.js';
import webhooksRouter from './routes/webhooks.js';
import autoTagRouter from './routes/autoTag.js';
import autoActionsRouter from './routes/autoActions.js';
import bannersRouter from './routes/banners.js';
import intelligenceRouter from './routes/intelligence.js';
import knowledgeRouter from './routes/knowledge.js';
import clustersRouter from './routes/clusters.js';
import smartLearnRouter from './routes/smartLearn.js';
import chatLevelsRouter from './routes/chatLevels.js';
import chatGamesRouter from './routes/chatGames.js';
import moderationRouter from './routes/moderation.js';
import meetingsRouter from './routes/meetings.js';
import changelogsRouter from './routes/changelogs.js';
import notificationsRouter from './routes/notifications.js';
import systemRouter from './routes/system.js';
import securityRouter from './routes/security.js';
import backupsRouter from './routes/backups.js';
import communityRouter from './routes/community.js';

try {
  validateEnv('api');
} catch (error) {
  console.error('❌ ' + error.message);
  process.exit(1);
}

const app = express();
const PORT = Number(process.env.PORT || process.env.SERVER_PORT || 3001);
app.disable('x-powered-by');
configureTrustProxy(app);
app.use(requestContext);
app.use(securityHeaders);
app.use(createHostGuard({ report: reportSecurityEvent }));

// CORS whitelist: WEB_ORIGIN là CSV. Không dùng wildcard cùng credential ở production.
const WEB_ORIGIN = (process.env.WEB_ORIGIN || 'http://localhost:5173,http://localhost:3001')
  .split(',')
  .map((s) => s.trim().replace(/\/$/, ''))
  .filter(Boolean);
if (process.env.NODE_ENV === 'production' && WEB_ORIGIN.includes('*')) {
  throw new Error('WEB_ORIGIN không được chứa * trong production');
}
app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true);
    if (WEB_ORIGIN.includes('*') || WEB_ORIGIN.includes(origin.replace(/\/$/, ''))) return cb(null, true);
    return cb(Object.assign(new Error('Origin không được phép'), { statusCode: 403, code: 'CORS_FORBIDDEN' }));
  },
  credentials: true,
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  allowedHeaders: ['Authorization', 'Content-Type', 'X-Bot-Secret', 'X-Bot-Actor', 'X-Request-Id', 'X-Requested-With', 'X-LeDat-Server', 'X-LeDat-Timestamp', 'X-LeDat-Nonce', 'X-LeDat-Content-SHA256', 'X-LeDat-Signature'],
  maxAge: 600,
}));
app.use(createOriginGuard(WEB_ORIGIN, { report: reportSecurityEvent }));
// Chặn sớm bot secret sai / IP dò secret trước khi tốn tài nguyên parse body và rate limit.
app.use(botSecretGuard);

// Upload base64 vẫn được hỗ trợ có giới hạn riêng để tương thích dashboard cũ.
// Mọi API thông thường chỉ được 1 MiB nhằm giảm nguy cơ memory/JSON DoS.
const uploadJson = express.json({ limit: process.env.UPLOAD_JSON_LIMIT || '8mb', strict: true });
const changelogUploadJson = express.json({ limit: process.env.CHANGELOG_UPLOAD_JSON_LIMIT || '28mb', strict: true });
app.use('/api/banners', uploadJson);
app.use('/api/config/setup-message', uploadJson);
app.use('/api/config/announcement', uploadJson);
app.use('/api/changelogs', changelogUploadJson);
app.use('/api/backups/import', uploadJson);
app.use(express.json({
  limit: process.env.API_JSON_LIMIT || '1mb',
  strict: true,
  // The LobbySign signer hashes the exact UTF-8 payload, before JSON parsing.
  verify(req, _res, buffer) { if (req.path.startsWith('/api/chat-levels/minecraft/')) req.rawBody = buffer.toString('utf8'); },
}));
app.use(express.urlencoded({ limit: '128kb', extended: false, parameterLimit: 100 }));

const QUIET_POLL_PATHS = new Set([
  '/api/moderation/slowmode/bot',
  '/api/moderation/run',
  '/api/community/giveaways/tick-due',
  '/api/system/heartbeat',
  '/api/auto-actions/run',
]);

// API không bao giờ được cache (dữ liệu theo phiên/quyền); asset tĩnh giữ no-cache để luôn revalidate.
app.use(noStoreApi);
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    if (process.env.LOG_INTERNAL_POLLING === 'true' || !QUIET_POLL_PATHS.has(req.path)) {
      console.log(`[${new Date().toISOString()}] [${req.requestId}] ${req.method} ${req.path}`);
    }
  } else {
    res.setHeader('Cache-Control', 'no-cache');
  }
  next();
});

const limiterMessage = { success: false, message: 'Quá nhiều request, vui lòng thử lại sau', code: 'RATE_LIMITED' };
const limiterHandler = (req, res, _next, options) => {
  reportSecurityEvent({ type: 'rate_limit.exceeded', req, metadata: { limit: options.limit ?? options.max } });
  res.status(options.statusCode || 429).json(limiterMessage);
};
const generalApiLimiter = rateLimit({
  windowMs: 60_000,
  max: Number(process.env.API_RATE_LIMIT || 300),
  standardHeaders: true,
  legacyHeaders: false,
  skip: isValidBotRequest,
  handler: limiterHandler,
});
const authLimiter = rateLimit({
  windowMs: 60_000,
  max: Number(process.env.AUTH_RATE_LIMIT || 20),
  standardHeaders: true,
  legacyHeaders: false,
  handler: limiterHandler,
});
const expensiveLimiter = rateLimit({
  windowMs: 60_000,
  max: Number(process.env.EXPENSIVE_RATE_LIMIT || 20),
  standardHeaders: true,
  legacyHeaders: false,
  skip: isValidBotRequest,
  handler: limiterHandler,
});

app.use('/api', generalApiLimiter);
app.get('/api/config/public', authLimiter, getLoginConfig);
app.use('/api/auth', authLimiter, authRouter);
app.use('/api/options', optionsRouter);
app.use('/api/tickets', ticketsRouter);
app.use('/api/messages', messagesRouter);
app.use('/api/staff', staffRouter);
app.use('/api/stats/export.csv', expensiveLimiter);
app.use('/api/stats', statsRouter);
app.use('/api/config/ai-provider/test', expensiveLimiter);
app.use('/api/config/ai-provider/playground', expensiveLimiter);
app.use('/api/config/ai-provider/:provider/test', expensiveLimiter);
app.use('/api/config/ai-provider/:provider/playground', expensiveLimiter);
app.use('/api/config', configRouter);
app.use('/api/audit', auditRouter);
app.use('/api/canned', cannedRouter);
app.use('/api/ratings', ratingsRouter);
app.use('/api/faqs', faqsRouter);
app.use('/api/webhooks', webhooksRouter);
app.use('/api/autotag', autoTagRouter);
app.use('/api/auto-actions', autoActionsRouter);
app.use('/api/banners', expensiveLimiter, bannersRouter);
app.use('/api/intelligence', intelligenceRouter);
app.use('/api/knowledge', knowledgeRouter);
app.use('/api/clusters', clustersRouter);
app.use('/api/smartlearn', smartLearnRouter);
app.use('/api/chat-levels', chatLevelsRouter);
app.use('/api/chat-games', chatGamesRouter);
app.use('/api/moderation', moderationRouter);
app.use('/api/meetings', meetingsRouter);
app.use('/api/changelogs', changelogsRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/system', systemRouter);
app.use('/api/security', securityRouter);
app.use('/api/backups', backupsRouter);
app.use('/api/community', communityRouter);

const UPLOAD_ROOT = join(__dirname, '../../uploads');
const PUBLIC_IMAGE_PATH = /\.(?:png|jpe?g|gif|webp)$/i;
app.use('/uploads', (req, res, next) => {
  let pathname;
  try { pathname = decodeURIComponent(req.path); } catch { return res.status(400).send('Bad request'); }
  if (!PUBLIC_IMAGE_PATH.test(pathname) || pathname.includes('..') || pathname.includes('\\')) {
    return res.status(404).send('Not found');
  }
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'");
  res.setHeader('Content-Disposition', 'inline');
  next();
}, express.static(UPLOAD_ROOT, {
  dotfiles: 'deny',
  fallthrough: false,
  immutable: true,
  maxAge: '365d',
  index: false,
  redirect: false,
  setHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Chỉ ảnh đã kiểm tra magic bytes được public; cho phép dashboard/CDN nhúng ảnh.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  },
}));

app.get('/health', async (_req, res) => {
  const result = await performHealthCheck({ db: prisma });
  res.status(result.statusCode).json(result.payload);
});

// Chỉ phục vụ Vue build đã được tạo từ source hiện tại. Không fallback sang bundle cũ.
const WEB_ROOT = existsSync(WEB_DIST) ? WEB_DIST : null;
if (WEB_ROOT) {
  app.use(express.static(WEB_ROOT, {
    setHeaders(res, filePath) {
      // Some embedded WebViews reject module scripts served as application/javascript.
      if (filePath.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript; charset=UTF-8');
    },
  }));

  // OAuth callback redirect (giữ query params)
  app.get('/auth/callback', (req, res) => {
    const q = new URLSearchParams(req.query).toString();
    res.redirect('/auth-callback' + (q ? '?' + q : ''));
  });

  // SPA fallback — mọi route không match /api thì trả index.html
  app.get(/^\/(?!api|socket\.io|health).*/, (_req, res) => {
    const index = join(WEB_ROOT, 'index.html');
    if (existsSync(index)) return res.sendFile(index);
    res.status(503).send('Web build not found');
  });

  console.log(`🌐 Web Dashboard served from: ${WEB_ROOT}`);
} else {
  app.get('/', (_req, res) => res.status(503).send('<h3 style="font-family:sans-serif;padding:20px">Web build chưa có. Chạy <code>npm run build</code> trước khi triển khai.</h3>'));
}

app.use((req, res) => {
  if (req.path.startsWith('/api')) return res.status(404).json({ success: false, message: 'Không tìm thấy endpoint' });
  res.status(404).send('Not found');
});
app.use(apiErrorHandler);

const httpServer = http.createServer(app);
// Giảm bề mặt slowloris / header flood. Giá trị đủ rộng cho upload base64 chậm (requestTimeout 5 phút).
httpServer.headersTimeout = 20_000;
httpServer.requestTimeout = 300_000;
httpServer.keepAliveTimeout = 10_000;
httpServer.maxHeadersCount = 64;

/**
 * IP client cho Socket.IO theo cùng quy tắc `trust proxy` của Express:
 * dựng request giả kế thừa `app.request` để dùng đúng getter `req.ip`.
 */
function resolveSocketIp(rawRequest) {
  try {
    const probe = Object.create(app.request);
    probe.app = app;
    probe.headers = rawRequest.headers || {};
    probe.socket = rawRequest.socket;
    probe.connection = rawRequest.socket;
    return probe.ip || rawRequest.socket?.remoteAddress;
  } catch {
    return rawRequest?.socket?.remoteAddress;
  }
}

attachSocket(httpServer, { corsOrigins: WEB_ORIGIN, resolveIp: resolveSocketIp, onSecurityEvent: reportSecurityEvent });

let shuttingDown = false;
let conversationCleanupTimer = null;

async function ensureModerationConfigInitialized() {
  try {
    const guildConfig = await prisma.guildConfig.findFirst();
    if (!guildConfig) return;
    let parsed = {};
    try {
      parsed = JSON.parse(guildConfig.moderationConfig || '{}');
    } catch {
      parsed = {};
    }
    const defaultChannels = [
      '1509925929722445864', // #┃💭┃ᴄʜᴀᴛ
      '1412018905399951431', // #cʜᴀᴛ﹒sᴍᴘ
      '1493617706010935457', // #cʜᴀᴛ﹒skyblock
      '1502994644450152551', // #cʜᴀᴛ﹒sᴜʀᴠɪᴠᴀʟ
      '1500489563477639208', // #cʜᴀᴛ﹒boxpvp
      '1480113802761732187', // #cʜᴀᴛ﹒ᴛᴜᴛɪᴇ̂ɴ
      '1577984230083002468', // #cʜᴀᴛ﹒skyfree
      '1390328557921898576', // #┃📷┃ᴀ̉ɴʜ
      '1504856624479731763', // #┃☄️┃ɴốɪ﹒ᴛừ
      '1415961285320769536', // #┃📛┃ᴛᴏ̂́﹒ᴄᴀ́ᴏ
    ];
    const currentChannels = Array.isArray(parsed.channelIds) ? parsed.channelIds : [];
    const mergedChannels = [...new Set([...currentChannels, ...defaultChannels])];
    const hasMissingDefaultChannel = defaultChannels.some((id) => !currentChannels.includes(id));

    const dataUpdate = {};
    const parsedMinConf = Number(parsed.aiWatchdogMinConfidence);
    const parsedStrikeConf = Number(parsed.aiWatchdogStrikeConfidence);
    const rawLearned = Array.isArray(parsed.learnedPatterns) ? parsed.learnedPatterns : [];
    const { isSafeLearnedPattern } = await import('../moderation/config.js');
    const cleanedLearned = rawLearned.filter(
      (p) =>
        isSafeLearnedPattern(p?.pattern, p?.category, p?.confidence)
        && Number(p?.confidence) >= 0.92
        && !/\.{2,}/.test(String(p?.pattern || '')),
    );
    const needsRelaxedWatchdog =
      !Number.isFinite(parsedMinConf)
      || parsedMinConf < 0.89
      || !Number.isFinite(parsedStrikeConf)
      || parsedStrikeConf < 0.95
      || cleanedLearned.length !== rawLearned.length;

    const needsUnverifiedCooldownInit =
      parsed.unverifiedChatCooldownEnabled === undefined
      || parsed.unverifiedChatCooldownSeconds === undefined;

    if (!parsed.enabled || hasMissingDefaultChannel || !parsed.autoDeleteToxic || needsRelaxedWatchdog || needsUnverifiedCooldownInit) {
      const updated = {
        ...parsed,
        enabled: true,
        channelIds: mergedChannels,
        logChannelId: parsed.logChannelId || '1390328558102122558',
        antiToxicEnabled: true,
        autoDeleteToxic: true,
        autoDeleteSpam: true,
        autoTimeoutSpam: true,
        slowmodeEnabled: true,
        remindersEnabled: true,
        unverifiedChatCooldownEnabled: typeof parsed.unverifiedChatCooldownEnabled === 'boolean'
          ? parsed.unverifiedChatCooldownEnabled
          : true,
        unverifiedChatCooldownSeconds: Number.isInteger(parsed.unverifiedChatCooldownSeconds)
          && parsed.unverifiedChatCooldownSeconds >= 0
          && parsed.unverifiedChatCooldownSeconds <= 300
          ? parsed.unverifiedChatCooldownSeconds
          : 15,
        aiWatchdogMinConfidence: needsRelaxedWatchdog ? Math.max(0.90, Number.isFinite(parsedMinConf) ? parsedMinConf : 0.90) : parsed.aiWatchdogMinConfidence,
        aiWatchdogStrikeConfidence: needsRelaxedWatchdog ? Math.max(0.96, Number.isFinite(parsedStrikeConf) ? parsedStrikeConf : 0.96) : parsed.aiWatchdogStrikeConfidence,
        learnedPatterns: cleanedLearned,
      };
      dataUpdate.moderationConfig = JSON.stringify(updated);
      console.log(`🛡️ Watchdog Moderation initialized (${mergedChannels.length} channels, minConf=${updated.aiWatchdogMinConfidence}, purged ${rawLearned.length - cleanedLearned.length} unsafe patterns)`);
    }

    const SKYFREE_CHAT_CHANNEL_ID = '1577984230083002468';
    for (const field of ['aiChatConfig', 'conversationLearningConfig']) {
      try {
        const synced = syncChannelWithSibling(guildConfig[field] || '{}', SKYFREE_CHAT_CHANNEL_ID);
        if (synced) {
          dataUpdate[field] = JSON.stringify(synced);
          console.log(`💬 Synced #cʜᴀᴛ﹒skyfree (${SKYFREE_CHAT_CHANNEL_ID}) into ${field}`);
        }
      } catch {}
    }
    const smartIds = supportIds(guildConfig.smartSupportChannelIds);
    if (smartIds.includes('1493617706010935457') && !smartIds.includes(SKYFREE_CHAT_CHANNEL_ID)) {
      dataUpdate.smartSupportChannelIds = [...smartIds, SKYFREE_CHAT_CHANNEL_ID].join(',');
    }

    if (guildConfig.smartSupportEnabled && !guildConfig.smartMentionOnly) {
      dataUpdate.smartSupportEnabled = false;
      dataUpdate.smartMentionOnly = true;
      dataUpdate.smartClarificationEnabled = false;
      console.log('🔇 Disabled unprompted public Smart Assistant replies (smartSupportEnabled=false, smartMentionOnly=true, smartClarificationEnabled=false)');
    }

    const oldParagraph = 'Để đảm bảo chúng tôi cung cấp cho bạn sự hỗ trợ hiệu quả nhất, vui lòng sử dụng menu bên dưới để phân loại yêu cầu của bạn. Bước này ngay lập tức cho phép đội ngũ staff của chúng tôi giải quyết nhu cầu của bạn một cách nhanh chóng và chính xác.';
    if (guildConfig.embedTitle && guildConfig.embedTitle.includes('CHÀO MỪNG BẠN ĐẾN VỚI KHU HỖ TRỢ')) {
      dataUpdate.embedTitle = '🎫 HỖ TRỢ!';
    }
    if (guildConfig.embedDesc && guildConfig.embedDesc.includes('Để đảm bảo chúng tôi cung cấp cho bạn sự hỗ trợ hiệu quả nhất')) {
      dataUpdate.embedDesc = guildConfig.embedDesc
        .replace(oldParagraph, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }

    // Chuyển hướng logChannelId nếu đang trỏ nhầm vào kênh public #┃🎫┃ᴛɪᴄᴋᴇᴛ (1390328557921898578) hoặc ID cũ
    if (
      guildConfig.logChannelId === '1390328557921898578'
      || guildConfig.logChannelId === '1396215763361988679'
      || (guildConfig.embedChannelId && guildConfig.logChannelId === guildConfig.embedChannelId)
    ) {
      dataUpdate.logChannelId = '1390328558102122560'; // #log-ticket
      console.log('🔧 Redirected GuildConfig.logChannelId from #ticket panel to #log-ticket (1390328558102122560)');
    }

    // Bật Giờ Vàng X2 XP (20:00 - 22:00) & Mini-Game Giải Mã Từ Vựng (scramble) trong chatLevelConfig
    try {
      const chatLvl = JSON.parse(guildConfig.chatLevelConfig || '{}');
      let chatLvlChanged = false;
      if (chatLvl.happyHourEnabled === undefined) {
        chatLvl.happyHourEnabled = true;
        chatLvl.happyHourStart = 20;
        chatLvl.happyHourEnd = 22;
        chatLvl.happyHourMultiplier = 2.0;
        chatLvlChanged = true;
      }
      if (chatLvl.chatGames && Array.isArray(chatLvl.chatGames.categories) && !chatLvl.chatGames.categories.includes('scramble')) {
        chatLvl.chatGames.categories = [...new Set([...chatLvl.chatGames.categories, 'scramble'])];
        chatLvlChanged = true;
      }
      if (chatLvlChanged) {
        dataUpdate.chatLevelConfig = JSON.stringify(chatLvl);
        console.log('⚡ Enabled Happy Hour X2 XP (20:00-22:00) & Scramble Mini-Game in chatLevelConfig');
      }
    } catch {}

    // Nới lỏng ngưỡng SLA mặc định cũ (15p/1h/4h/24h -> 1h/4h/12h/72h) một lần duy nhất cho server vận hành thực tế
    if (process.env.NODE_ENV !== 'test') {
      if (guildConfig.slaUrgentMinutes === 15) dataUpdate.slaUrgentMinutes = 60;
      if (guildConfig.slaHighMinutes === 60) dataUpdate.slaHighMinutes = 240;
      if (guildConfig.slaNormalMinutes === 240) dataUpdate.slaNormalMinutes = 720;
      if (guildConfig.slaResolutionMinutes === 1440) dataUpdate.slaResolutionMinutes = 4320;
      if (guildConfig.slaNormalMinutes === 240) {
        const relaxedOpts = await prisma.option.updateMany({
          where: { slaResponseMinutes: { in: [10, 15, 30, 45, 60] } },
          data: { slaResponseMinutes: null },
        }).catch(() => ({ count: 0 }));
        const relaxedResOpts = await prisma.option.updateMany({
          where: { slaResolutionMinutes: { in: [120, 240, 480, 720, 1440] } },
          data: { slaResolutionMinutes: null },
        }).catch(() => ({ count: 0 }));
        console.log(`⏱️ Relaxed Ticket SLA defaults (1h/4h/12h/72h) & cleared ${relaxedOpts.count + relaxedResOpts.count} tight legacy option overrides`);
      }
    }

    if (Object.keys(dataUpdate).length > 0) {
      await prisma.guildConfig.update({
        where: { id: guildConfig.id },
        data: dataUpdate,
      });
    }

    // Đánh dấu slaBreachedAt cho các ticket cũ đã từng ghi log ticket.sla.breach để không bao giờ báo lặp lại
    const staleCutoff = new Date(Date.now() - 24 * 3600_000);
    await prisma.ticket.updateMany({
      where: {
        status: { in: ['open', 'claimed'] },
        slaBreachedAt: null,
        openedAt: { lte: staleCutoff },
      },
      data: { slaBreachedAt: new Date() },
    }).catch(() => {});

    // Đồng bộ firstResponseAt cho mọi ticket đang mở mà đã có tin nhắn phản hồi từ Admin/Staff (authorId != creatorId)
    const activeUnanswered = await prisma.ticket.findMany({
      where: {
        status: { in: ['open', 'claimed'] },
        firstResponseAt: null,
      },
      select: { id: true, creatorId: true, watchers: true, workflowStatus: true },
    });
    const startupStaffIdSet = activeUnanswered.length > 0
      ? new Set((await prisma.staff.findMany({ select: { discordId: true } })).map((s) => s.discordId))
      : new Set();
    for (const t of activeUnanswered) {
      const firstReply = await prisma.message.findFirst({
        where: buildStaffReplyLookupWhere(t, startupStaffIdSet),
        orderBy: { timestamp: 'asc' },
        select: { timestamp: true },
      });
      if (firstReply?.timestamp) {
        await prisma.ticket.update({
          where: { id: t.id },
          data: {
            firstResponseAt: firstReply.timestamp,
            lastStaffMessageAt: firstReply.timestamp,
            workflowStatus: t.workflowStatus === 'waiting_staff' ? 'waiting_user' : t.workflowStatus,
          },
        }).catch(() => {});
      }
    }

    // Hủy mọi hàng đợi cảnh báo SLA / Auto-Escalate còn tồn đọng của các ticket đã có Admin/Staff trả lời
    const answeredTickets = await prisma.ticket.findMany({
      where: {
        OR: [
          { firstResponseAt: { not: null } },
          { lastStaffMessageAt: { not: null } },
          { claimerId: { not: null } },
        ],
      },
      select: { id: true },
    });
    if (answeredTickets.length > 0) {
      await prisma.botActionDelivery.updateMany({
        where: {
          kind: { in: ['sla-breach', 'auto-escalate'] },
          status: { in: ['pending', 'retry', 'processing'] },
          ticketId: { in: answeredTickets.map((t) => t.id) },
        },
        data: { status: 'delivered', deliveredAt: new Date(), lockedAt: null },
      }).catch(() => {});
    }
  } catch (error) {
    console.warn('[MODERATION INIT]', error?.message || error);
  }
}

async function cleanupExpiredSmartConversations() {
  try {
    const result = await prisma.smartConversation.deleteMany({
      where: { expiresAt: { lte: new Date() } },
    });
    if (result.count > 0) console.log(`[SMART CLEANUP] Đã xóa ${result.count} hội thoại hết hạn`);
  } catch (error) {
    // Database cũ chưa migrate vẫn phải cho API tiếp tục khởi động.
    if (!String(error?.message || '').includes('SmartConversation')) {
      console.error('[SMART CLEANUP]', error);
    }
  }
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n🛑 Nhận ${signal}, đang đóng API...`);

  // A leased learning job can be recovered after a bounded process shutdown.
  const forceExit = setTimeout(() => process.exit(1), 10_000);
  forceExit.unref();
  if (conversationCleanupTimer) clearInterval(conversationCleanupTimer);
  stopMetricsSampler();
  stopHousekeeping();
  await stopTicketLearningWorker();
  await stopWebhookWorker().catch((error) => console.error('[WEBHOOK WORKER STOP]', error));

  httpServer.close(async () => {
    await closeDb().catch((error) => console.error('[DB CLOSE]', error));
    clearTimeout(forceExit);
    process.exit(0);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('[API UNHANDLED REJECTION]', reason instanceof Error ? (reason.stack || reason.message) : reason);
});
process.on('uncaughtException', (error) => {
  console.error('[API UNCAUGHT EXCEPTION]', error?.stack || error?.message || error);
  setTimeout(() => process.exit(1), 250).unref();
});
httpServer.on('error', (error) => {
  console.error('[API HTTP SERVER ERROR]', error?.stack || error?.message || error);
  if (error?.code === 'EADDRINUSE' || error?.code === 'EACCES') {
    setTimeout(() => process.exit(1), 250).unref();
  }
});

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

initDb().then(async () => {
  const clusterBootstrap = await ensureDefaultClusters(prisma);
  console.log(`🗺️ Multi‑Cluster ready: ${clusterBootstrap.total} cụm • tạo mới ${clusterBootstrap.created}`);
  await ensureModBlacklistInitialized(process.env.GUILD_ID || '1390328557040828569').catch(() => {});
  await ensureModerationConfigInitialized();
  await cleanupSyntheticTestChangelogs().catch(() => {});
  await cleanupExpiredSmartConversations();
  startWebhookWorker();
  startTicketLearningWorker();
  startMetricsSampler();
  startHousekeeping();
  conversationCleanupTimer = setInterval(cleanupExpiredSmartConversations, 30 * 60_000);
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`✅ Server is ready and listening on http://0.0.0.0:${PORT} (http://localhost:${PORT})`);
    console.log(`✅ API + Web + Socket.IO chạy tại http://localhost:${PORT}`);
  });
}).catch((err) => {
  console.error('❌ Lỗi khởi động DB:', err);
  process.exit(1);
});
