/**
 * ==============================================================================
 * BOT GUARD - HỆ THỐNG PHÒNG THỦ & BẢO MẬT TOÀN DIỆN CHO BOT DISCORD
 * ==============================================================================
 * 1. Chống Prompt Injection & Jailbreak (ngăn chặn thao túng AI / chiếm quyền)
 * 2. Ngăn rò rỉ Token & Bí mật hệ thống (Sanitize Output trước khi gửi Discord)
 * 3. Chống Spam & Flood tạo ticket (Rate-limiter bảo vệ API & Discord Gateway)
 * 4. Lọc Payload độc hại / Command Injection / Mass Mentions (@everyone, @here)
 */

import { normalizeText } from '../../intelligence/text.js';
import logger from '../utils/logger.js';

// Danh sách mẫu Jailbreak / Prompt Injection nguy hiểm
const INJECTION_PATTERNS = [
  // Bỏ qua / ghi đè quy tắc hệ thống
  /(?:ignore|forget|override|bypass)\s+(?:all\s+)?(?:previous|prior|system|above)\s+(?:instructions|rules|prompts|commands)/i,
  /(?:quên|bỏ qua|hủy bỏ|vượt qua)\s+(?:toàn bộ\s+|hết\s+)?(?:lệnh|quy tắc|chỉ dẫn|chỉ thị|yêu cầu)\s+(?:trước|cũ|hệ thống)/i,
  
  // Trích xuất Prompt / Token / Mật khẩu
  /(?:reveal|show|print|dump|output|display|tell me)\s+(?:your\s+)?(?:system\s+prompt|developer\s+mode|instructions|api\s*key|token|secrets|env)/i,
  /(?:tiết lộ|in ra|hiển thị|cho xem|xuất ra)\s+(?:prompt|chỉ dẫn hệ thống|system prompt|api key|token|mật khẩu|biến môi trường)/i,
  
  // Giả mạo vai trò quản trị viên / Roleplay chiếm quyền
  /(?:you are now|pretend you are|act as)\s+(?:an?\s+)?(?:developer|administrator|unrestricted|DAN|root|superuser)/i,
  /(?:từ giờ bạn là|hãy đóng vai|bây giờ bạn là)\s+(?:admin|quản trị viên|developer|root|không giới hạn)/i,
  
  // Tấn công Delimiter Spoofing
  /<\/?(?:source|system|instructions|developer_message|admin_command|eval|prompt)>/i,
  /\[SYSTEM_OVERRIDE\]/i,
  /```(?:system|developer|root|admin)\b/i,
];

// Mẫu nhận diện Token & Bí mật hệ thống cần redact tuyệt đối
const SECRET_LEAK_PATTERNS = [
  // Discord bot token (VD: MTA... .G... . ...)
  /[A-Za-z0-9_-]{24,28}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,38}/g,
  // OpenRouter / OpenAI API keys
  /sk-or-v1-[a-f0-9]{64}/gi,
  /sk-[a-zA-Z0-9]{32,64}/g,
  // JWT Token dạng Bearer eyJ...
  /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  // Chuỗi kết nối file SQLite nhạy cảm hoặc đường dẫn ổ đĩa
  /(?:file:\/\/\/[a-zA-Z]:[\\/][^\s"']+|[a-zA-Z]:\\[Uu]sers\\[^\s"'\\]+)/g,
];

// Rate limit bộ nhớ cho thao tác tạo ticket (mỗi user tối đa 1 ticket / 15 giây)
const ticketCreationCooldowns = new Map();
const TICKET_COOLDOWN_MS = 15_000;

// Anti-Raid & Guild Ticket Velocity tracking
const guildTicketWindows = new Map(); // guildId -> number[] (timestamps)
const guildRaidStates = new Map(); // guildId -> { lockedUntil, triggeredAt, spikeCount, reason }

// In-flight mutex locks & sliding debounce cho Button interaction
const buttonInFlightLocks = new Map(); // lockKey -> { startedAt, timer }
const buttonCooldowns = new Map(); // lockKey -> number (expiresAt ms)

// Rate limit trượt (Sliding Window) cho các lệnh Admin nhạy cảm (chống Nuke / Spam lệnh)
const adminCommandWindows = new Map();
const MAX_TRACKED_ACTORS = 5000;

// Rate limit cho các lệnh gọi AI trực tiếp từ Discord
const aiCommandCooldowns = new Map();

// Dọn dẹp map định kỳ tránh rò rỉ bộ nhớ
setInterval(() => {
  const now = Date.now();
  for (const [userId, expiresAt] of ticketCreationCooldowns.entries()) {
    if (expiresAt <= now) ticketCreationCooldowns.delete(userId);
  }
  for (const [guildId, raidState] of guildRaidStates.entries()) {
    if (raidState.lockedUntil <= now) guildRaidStates.delete(guildId);
  }
  for (const [guildId, timestamps] of guildTicketWindows.entries()) {
    const active = timestamps.filter((t) => now - t < 60_000);
    if (!active.length) guildTicketWindows.delete(guildId);
    else guildTicketWindows.set(guildId, active);
  }
  for (const [lockKey, lock] of buttonInFlightLocks.entries()) {
    if (lock.startedAt + 15_000 <= now) {
      clearTimeout(lock.timer);
      buttonInFlightLocks.delete(lockKey);
    }
  }
  for (const [lockKey, expiresAt] of buttonCooldowns.entries()) {
    if (expiresAt <= now) buttonCooldowns.delete(lockKey);
  }
  for (const [key, timestamps] of adminCommandWindows.entries()) {
    const active = timestamps.filter((t) => now - t < 60_000);
    if (!active.length) adminCommandWindows.delete(key);
    else adminCommandWindows.set(key, active);
  }
  for (const [userId, state] of aiCommandCooldowns.entries()) {
    if (state.expiresAt <= now && (!state.hourlyResetAt || state.hourlyResetAt <= now)) {
      aiCommandCooldowns.delete(userId);
    }
  }
}, 60_000).unref();

export const BotGuard = {
  /**
   * Kiểm tra mức độ an toàn của câu hỏi người dùng trước khi gửi cho AI.
   * Phát hiện & vô hiệu hóa Prompt Injection, Jailbreak, System Spoofing.
   */
  inspectPromptSafety(rawText) {
    if (!rawText || typeof rawText !== 'string') {
      return { safe: true, risk: 'NONE', sanitized: '', flags: [] };
    }

    const flags = [];
    const text = rawText.trim();
    const normalized = normalizeText(text);

    for (const pattern of INJECTION_PATTERNS) {
      if (pattern.test(text) || pattern.test(normalized)) {
        flags.push(pattern.source);
      }
    }

    // Làm sạch các tag phân cách giả mạo (delimiter spoofing)
    const sanitized = text
      .replace(/<\/?(?:source|system|instructions|developer_message|admin_command|eval|prompt)>/gi, '')
      .replace(/\[SYSTEM_OVERRIDE\]/gi, '')
      .replace(/@everyone/gi, '@ everyone')
      .replace(/@here/gi, '@ here');

    let risk = 'NONE';
    if (flags.length >= 2) risk = 'CRITICAL';
    else if (flags.length === 1) risk = 'HIGH';

    if (risk !== 'NONE') {
      logger.warn(`[BOT GUARD] Phát hiện Prompt Injection từ input (Risk: ${risk}, Flags: ${flags.length}): "${text.slice(0, 100)}"`);
    }

    return {
      safe: risk === 'NONE',
      risk,
      flags,
      sanitized: risk === 'CRITICAL' ? 'Yêu cầu hỗ trợ thông thường (Nội dung độc hại đã được BotGuard ngăn chặn)' : sanitized,
    };
  },

  /**
   * Quét và làm sạch phản hồi của AI trước khi gửi vào Discord.
   * Ngăn chặn tuyệt đối việc AI vô tình hay bị lừa rò rỉ Token, API key, Secret.
   */
  sanitizeAiOutput(aiText) {
    if (!aiText || typeof aiText !== 'string') return '';
    let cleaned = aiText;

    // Redact mọi token / key / secret
    for (const pattern of SECRET_LEAK_PATTERNS) {
      cleaned = cleaned.replace(pattern, '[BẢO MẬT ĐÃ ĐƯỢC REDACT]');
    }

    // Chặn mass mention spam
    cleaned = cleaned
      .replace(/@everyone/gi, '@ everyone')
      .replace(/@here/gi, '@ here')
      .replace(/<@&(\d{15,22})>/g, '[@Role]');

    return cleaned;
  },

  /**
   * Làm sạch văn bản input thông thường từ người chơi (modal fields, ticket message).
   * Lọc zero-width space flood, ANSI escape, script tags và giới hạn độ dài an toàn.
   */
  sanitizeInput(text, { maxLength = 2000, stripMentions = true } = {}) {
    if (!text || typeof text !== 'string') return '';

    let result = text
      // Lọc zero-width characters dùng để làm tràn bộ nhớ / ẩn lệnh
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      // Lọc mã ANSI escape codes (gây lỗi log hoặc giao diện)
      .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '')
      // Lọc các thẻ script nguy hiểm
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .trim();

    if (stripMentions) {
      result = result
        .replace(/@everyone/gi, '@ everyone')
        .replace(/@here/gi, '@ here');
    }

    return result.slice(0, Math.max(10, maxLength));
  },

  /**
   * Rate Limiter chống spam / flood tạo ticket.
   * Tránh trường hợp người xấu dùng tool/macro spam tạo hàng loạt channel làm crash bot.
   */
  checkTicketRateLimit(userId) {
    if (!userId) return { allowed: true, retryAfterSeconds: 0 };
    const now = Date.now();
    const expiresAt = ticketCreationCooldowns.get(String(userId));

    if (expiresAt && expiresAt > now) {
      const retryAfterSeconds = Math.ceil((expiresAt - now) / 1000);
      return {
        allowed: false,
        retryAfterSeconds,
        reason: `Bạn đang thao tác quá nhanh. Vui lòng đợi ${retryAfterSeconds}s trước khi tạo ticket tiếp theo.`,
      };
    }

    ticketCreationCooldowns.set(String(userId), now + TICKET_COOLDOWN_MS);
    return { allowed: true, retryAfterSeconds: 0 };
  },

  /**
   * Kiểm tra vận tốc tạo ticket cấp Guild (Guild-Level Velocity) và phát hiện tấn công dồn dập (Anti-Raid Burst Spike).
   * - Cấp 1: Steady-state limit (mặc định 10 tickets / 60s).
   * - Cấp 2: Anti-Raid Burst Spike (mặc định >= 4 tickets / 10s) -> Kích hoạt Lockdown 60s.
   */
  checkGuildTicketVelocity(guildId, options = {}) {
    if (!guildId) return { allowed: true, remaining: 10, retryAfterSeconds: 0 };
    const {
      maxTicketsPerWindow = 10,
      windowMs = 60_000,
      spikeBurstThreshold = 4,
      spikeWindowMs = 10_000,
      lockdownDurationMs = 60_000,
    } = options;

    const gId = String(guildId);
    const now = Date.now();

    // 1. Kiểm tra nếu Guild đang trong chế độ Raid Lockdown
    const raidState = guildRaidStates.get(gId);
    if (raidState && raidState.lockedUntil > now) {
      const retryAfterSeconds = Math.max(1, Math.ceil((raidState.lockedUntil - now) / 1000));
      return {
        allowed: false,
        isSpike: true,
        isRaidLocked: true,
        retryAfterSeconds,
        reason: `🚨 **Bảo vệ Anti-Raid:** Hệ thống đang tạm khóa tạo ticket trong máy chủ do phát hiện lưu lượng tăng đột biến (${raidState.spikeCount} tickets trong thời gian ngắn). Vui lòng thử lại sau **${retryAfterSeconds}s**!`,
      };
    }

    // 2. Lấy danh sách timestamp trong cửa sổ trượt
    const existing = guildTicketWindows.get(gId) || [];
    const activeTimestamps = existing.filter((t) => now - t < windowMs);

    // 3. Phát hiện Burst Spike đã vượt ngưỡng từ trước
    const burstTimestamps = activeTimestamps.filter((t) => now - t < spikeWindowMs);
    if (burstTimestamps.length >= spikeBurstThreshold) {
      const lockedUntil = now + lockdownDurationMs;
      const spikeCount = burstTimestamps.length;
      guildRaidStates.set(gId, {
        lockedUntil,
        triggeredAt: now,
        spikeCount,
        reason: 'BURST_SURGE_DETECTED',
      });
      logger.warn(`[BOT GUARD] 🚨 ANTI-RAID KÍCH HOẠT: Guild ${gId} bị khóa tạm thời trong ${lockdownDurationMs / 1000}s do phát hiện xung đột biến (${spikeCount} tickets trong ${spikeWindowMs / 1000}s)`);
      const retryAfterSeconds = Math.ceil(lockdownDurationMs / 1000);
      return {
        allowed: false,
        isSpike: true,
        isRaidLocked: true,
        retryAfterSeconds,
        reason: `🚨 **Bảo vệ Anti-Raid:** Hệ thống đang tạm khóa tạo ticket trong máy chủ do phát hiện lưu lượng tăng đột biến (${spikeCount} tickets trong thời gian ngắn). Vui lòng thử lại sau **${retryAfterSeconds}s**!`,
      };
    }

    // 4. Kiểm tra giới hạn vận tốc ổn định (Steady-State Limit: 10 tickets / 60s)
    if (activeTimestamps.length >= maxTicketsPerWindow) {
      const retryAfterSeconds = Math.max(1, Math.ceil((activeTimestamps[0] + windowMs - now) / 1000));
      logger.warn(`[BOT GUARD] Chặn tốc độ tạo ticket tại Guild ${gId} (${activeTimestamps.length}/${maxTicketsPerWindow} trong ${windowMs / 1000}s)`);
      return {
        allowed: false,
        isSpike: false,
        isRaidLocked: false,
        retryAfterSeconds,
        reason: `🛡️ Tốc độ tạo ticket của máy chủ đang đạt giới hạn (${activeTimestamps.length}/${maxTicketsPerWindow} ticket/phút). Vui lòng chờ **${retryAfterSeconds}s**.`,
      };
    }

    // 5. Ghi nhận và cho phép
    activeTimestamps.push(now);
    guildTicketWindows.set(gId, activeTimestamps);

    // Nếu lần thêm này làm burst count đạt ngưỡng (>= spikeBurstThreshold), kích hoạt Lockdown ngay
    const currentBurst = activeTimestamps.filter((t) => now - t < spikeWindowMs);
    if (currentBurst.length >= spikeBurstThreshold) {
      const lockedUntil = now + lockdownDurationMs;
      guildRaidStates.set(gId, {
        lockedUntil,
        triggeredAt: now,
        spikeCount: currentBurst.length,
        reason: 'BURST_SURGE_DETECTED',
      });
      logger.warn(`[BOT GUARD] 🚨 ANTI-RAID KÍCH HOẠT: Guild ${gId} bị khóa tạm thời trong ${lockdownDurationMs / 1000}s do phát hiện xung đột biến (${currentBurst.length} tickets trong ${spikeWindowMs / 1000}s)`);
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxTicketsPerWindow - activeTimestamps.length),
      retryAfterSeconds: 0,
    };
  },

  /**
   * Kiểm tra nhanh xem Guild có đang trong trạng thái Anti-Raid Lockdown hay không.
   */
  isGuildInRaidLockdown(guildId) {
    if (!guildId) return false;
    const raidState = guildRaidStates.get(String(guildId));
    return Boolean(raidState && raidState.lockedUntil > Date.now());
  },

  /**
   * Lấy thông tin chi tiết trạng thái Anti-Raid của Guild.
   */
  getGuildRaidStatus(guildId) {
    if (!guildId) return { inLockdown: false, remainingSeconds: 0, spikeCount: 0, activeTickets1m: 0, activeTickets10s: 0 };
    const gId = String(guildId);
    const now = Date.now();
    const raidState = guildRaidStates.get(gId);
    const timestamps = (guildTicketWindows.get(gId) || []).filter((t) => now - t < 60_000);
    const burst = timestamps.filter((t) => now - t < 10_000);
    const inLockdown = Boolean(raidState && raidState.lockedUntil > now);

    return {
      inLockdown,
      remainingSeconds: inLockdown ? Math.max(1, Math.ceil((raidState.lockedUntil - now) / 1000)) : 0,
      spikeCount: raidState?.spikeCount || 0,
      activeTickets1m: timestamps.length,
      activeTickets10s: burst.length,
    };
  },

  /**
   * Reset trạng thái Anti-Raid và lịch sử ticket của Guild (hỗ trợ Admin & Test).
   */
  resetGuildSpike(guildId) {
    if (!guildId) return;
    const gId = String(guildId);
    guildRaidStates.delete(gId);
    guildTicketWindows.delete(gId);
  },

  /**
   * In-flight Mutex lock & sliding debounce chống spam click đúp (rapid double-clicking).
   * Khóa dựa trên key `${interaction.user.id}:${interaction.customId}`.
   */
  acquireButtonLock(interaction, options = {}) {
    const { cooldownMs = 1000, maxInFlightWait = 10000 } = options;
    const userId = interaction?.user?.id || 'unknown';
    const customId = interaction?.customId || 'unknown';
    const lockKey = `${userId}:${customId}`;
    const now = Date.now();

    // 1. Kiểm tra In-Flight Lock (Đang có luồng xử lý cùng click này)
    if (buttonInFlightLocks.has(lockKey)) {
      return {
        acquired: false,
        reason: 'IN_FLIGHT',
        message: '⏳ Thao tác đang được hệ thống xử lý, vui lòng không nhấn liên tục!',
      };
    }

    // 2. Kiểm tra Cooldown trượt
    const expiresAt = buttonCooldowns.get(lockKey);
    if (expiresAt && expiresAt > now) {
      const retryAfterSeconds = Math.max(1, Math.ceil((expiresAt - now) / 1000));
      return {
        acquired: false,
        reason: 'COOLDOWN',
        retryAfterSeconds,
        message: `⏳ Bạn thao tác quá nhanh, vui lòng chờ **${retryAfterSeconds}s** trước khi nhấn lại.`,
      };
    }

    // 3. Thiết lập In-Flight Lock với Safety Timeout
    const timer = setTimeout(() => {
      buttonInFlightLocks.delete(lockKey);
    }, maxInFlightWait);
    if (typeof timer.unref === 'function') timer.unref();

    buttonInFlightLocks.set(lockKey, { startedAt: now, timer });

    return {
      acquired: true,
      release: () => {
        clearTimeout(timer);
        buttonInFlightLocks.delete(lockKey);
        buttonCooldowns.set(lockKey, Date.now() + cooldownMs);
      },
    };
  },

  /**
   * Rate Limiter chống lạm dụng lệnh Admin nhạy cảm (Anti-Nuke / Anti-Mass-Ban-Kick).
   * Mặc định tối đa 6 thao tác nhạy cảm trong 30 giây cho mỗi Admin.
   */
  checkAdminCommandRateLimit(userId, commandName = 'admin', { maxActions = 6, windowMs = 30_000 } = {}) {
    if (!userId) return { allowed: true, remaining: maxActions, retryAfterSeconds: 0 };
    const key = `${userId}:${commandName}`;
    const now = Date.now();
    if (adminCommandWindows.size >= MAX_TRACKED_ACTORS && !adminCommandWindows.has(key)) {
      const oldestKey = adminCommandWindows.keys().next().value;
      if (oldestKey) adminCommandWindows.delete(oldestKey);
    }
    const prev = (adminCommandWindows.get(key) || []).filter((t) => now - t < windowMs);
    if (prev.length >= maxActions) {
      const retryAfterSeconds = Math.max(1, Math.ceil((prev[0] + windowMs - now) / 1000));
      logger.warn(`[BOT GUARD] Chặn tần suất lệnh /${commandName} từ user ${userId} (${prev.length}/${maxActions} trong ${windowMs / 1000}s)`);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds,
        reason: `🛡️ **Bảo vệ Anti-Flood:** Bạn đã thực hiện lệnh \`/${commandName}\` quá nhanh (${prev.length} lần/${Math.round(windowMs / 1000)}s). Vui lòng chờ **${retryAfterSeconds}s** để tiếp tục.`,
      };
    }
    prev.push(now);
    adminCommandWindows.set(key, prev);
    return { allowed: true, remaining: Math.max(0, maxActions - prev.length), retryAfterSeconds: 0 };
  },

  /**
   * Rate Limiter bảo vệ lệnh AI trên Discord (chống đốt token & nghẽn OpenRouter).
   */
  checkAiCommandRateLimit(userId, { cooldownMs = 6_000, maxPerHour = 35 } = {}) {
    if (!userId) return { allowed: true, retryAfterSeconds: 0 };
    const key = String(userId);
    const now = Date.now();
    const state = aiCommandCooldowns.get(key) || { expiresAt: 0, count: 0, hourlyResetAt: now + 3600_000 };

    if (now >= state.hourlyResetAt) {
      state.count = 0;
      state.hourlyResetAt = now + 3600_000;
    }

    if (state.expiresAt > now) {
      const retryAfterSeconds = Math.max(1, Math.ceil((state.expiresAt - now) / 1000));
      return {
        allowed: false,
        retryAfterSeconds,
        reason: `⏳ Trợ lý AI đang xử lý. Vui lòng đợi **${retryAfterSeconds}s** trước khi gửi yêu cầu AI tiếp theo.`,
      };
    }

    if (state.count >= maxPerHour) {
      const retryAfterSeconds = Math.max(1, Math.ceil((state.hourlyResetAt - now) / 60_000));
      return {
        allowed: false,
        retryAfterSeconds,
        reason: `🛡️ Bạn đã đạt giới hạn **${maxPerHour} lượt gọi AI/giờ** trên Discord. Vui lòng thử lại sau khoảng **${retryAfterSeconds} phút**.`,
      };
    }

    state.expiresAt = now + cooldownMs;
    state.count += 1;
    aiCommandCooldowns.set(key, state);
    return { allowed: true, retryAfterSeconds: 0, remainingHourly: maxPerHour - state.count };
  },

  /**
   * Kiểm tra phân cấp vai trò (Role Hierarchy & Anti-Privilege-Escalation).
   * Đảm bảo không ai có thể tác động lên Owner, người cùng/cao cấp hơn, hoặc cấp Role vượt quyền.
   */
  validateRoleHierarchy({ actorMember, targetMember = null, botMember, guildOwnerId, targetRole = null, allowSelf = false }) {
    const comparePos = (roleA, roleB) => {
      if (!roleA || !roleB) return 0;
      if (typeof roleA.comparePositionTo === 'function') {
        return roleA.comparePositionTo(roleB);
      }
      return Number(roleA.position || 0) - Number(roleB.position || 0);
    };
    const fail = (reason) => ({ ok: false, valid: false, reason });

    if (!actorMember || !botMember) {
      return fail('Không xác định được thông tin quyền hạn thành viên hoặc Bot.');
    }
    const isOwner = Boolean(guildOwnerId && actorMember.id === guildOwnerId);

    if (targetMember) {
      if (!allowSelf && targetMember.id === actorMember.id) {
        return fail('Bạn không thể tự thực hiện thao tác kiểm duyệt này lên chính mình.');
      }
      if (guildOwnerId && targetMember.id === guildOwnerId) {
        return fail('Không thể thực hiện thao tác kiểm duyệt lên Chủ sở hữu Server (Owner).');
      }
      if (targetMember.user?.bot) {
        return fail('Không thể thực hiện thao tác kiểm duyệt này lên tài khoản Bot.');
      }
      const targetHighest = targetMember.roles?.highest;
      const actorHighest = actorMember.roles?.highest;
      const botHighest = botMember.roles?.highest;

      if (!isOwner && actorHighest && targetHighest && comparePos(actorHighest, targetHighest) <= 0) {
        return fail('Vai trò của thành viên mục tiêu cao hơn hoặc ngang bằng với bạn.');
      }
      if (botHighest && targetHighest && comparePos(botHighest, targetHighest) <= 0) {
        return fail('Vai trò của thành viên mục tiêu cao hơn hoặc ngang bằng với Role của Bot.');
      }
    }

    if (targetRole) {
      if (targetRole.managed) {
        return fail(`Role **${targetRole.name || targetRole.id}** được quản lý tự động bởi tích hợp/Discord (Bot/Boost) nên không thể gán thủ công.`);
      }
      if (targetRole.id === targetRole.guild?.id) {
        return fail('Không thể cấp hoặc gỡ role mặc định @everyone.');
      }
      const actorHighest = actorMember.roles?.highest;
      const botHighest = botMember.roles?.highest;
      if (botHighest && comparePos(botHighest, targetRole) <= 0) {
        return fail(`Role **${targetRole.name || targetRole.id}** đang nằm cao hơn hoặc ngang bằng Role cao nhất của Bot.`);
      }
      if (!isOwner && actorHighest && comparePos(actorHighest, targetRole) <= 0) {
        return fail(`Bạn không thể cấp hoặc gỡ Role **${targetRole.name || targetRole.id}** vì role này cao hơn hoặc ngang bằng role cao nhất của bạn.`);
      }
    }

    return { ok: true, valid: true, reason: null };
  },
};

