// Bộ phân loại Watchdog theo ngữ cảnh hội thoại (kế thừa kiến trúc SkyBotNet Batch Classifier)
// Ưu tiên MiniMax (MiniMax-M3 / MiniMax-M2) khi có key, tự động fallback sang OpenRouter nếu cần.

import { requestAiCompletion } from './ai-completion.js';
import { getAiProviderStatus } from './aiProvider.js';
import { isAdminAiOnly } from './ai-policy.js';
import { isSafeLearnedPattern, normalizeModerationConfig } from '../moderation/config.js';
import {
  looksLikeCasualGamerSlang,
  looksLikeExternalAdOrLink,
  looksLikeHarmlessBotOrMorseBanter,
  looksLikeInGameOnlyTrade,
  looksLikeOfficialServerMention,
  looksLikeServerPriceChat,
  rmtEvidence,
  scamEvidence,
  toxicEvidence,
} from '../moderation/policy.js';

export const WATCHDOG_CATEGORIES = Object.freeze([
  'toxic',
  'trading_vnd',
  'drama',
  'spam',
  'clean',
]);

const CATEGORY_ALIASES = Object.freeze({
  toxic: 'toxic',
  harassment: 'toxic',
  insult: 'toxic',
  profanity: 'toxic',
  hate: 'toxic',
  trading_vnd: 'trading_vnd',
  rmt: 'trading_vnd',
  real_money_trading: 'trading_vnd',
  vnd: 'trading_vnd',
  drama: 'drama',
  conflict: 'drama',
  flame: 'drama',
  argument: 'drama',
  spam: 'spam',
  flood: 'spam',
  advertising: 'spam',
  scam: 'spam',
  clean: 'clean',
  safe: 'clean',
  benign: 'clean',
  normal: 'clean',
  ok: 'clean',
});

const LEARNABLE_CATEGORIES = new Set(['toxic', 'trading_vnd', 'drama', 'spam']);

function normalizeCategory(raw = '') {
  const key = String(raw || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
  return CATEGORY_ALIASES[key] || 'clean';
}

function clampConfidence(value, fallback = 0.0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, Number(n.toFixed(3))));
}

function stripMarkdownFences(rawText = '') {
  const trimmed = String(rawText || '').trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced) return fenced[1].trim();
  return trimmed;
}

function extractBalancedJson(rawText = '', openChar = '{', closeChar = '}') {
  const str = String(rawText || '');
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === openChar) {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === closeChar && depth > 0) {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        const candidate = str.slice(start, i + 1);
        try {
          return JSON.parse(candidate);
        } catch {
          start = -1;
        }
      }
    }
  }
  return null;
}

export function buildWatchdogSystemPrompt(learnedPatterns = []) {
  const lines = [
    'Bạn là hệ thống AI Watchdog kiểm duyệt kênh chat cộng đồng Minecraft/Discord tiếng Việt (iS7mc.net).',
    'Nhiệm vụ: Phân loại TỪNG tin nhắn dựa trên TOÀN BỘ NGỮ CẢNH hội thoại theo tinh thần THOÁNG, TỰ NHIÊN, KHÔNG cứng nhắc hay máy móc.',
    '',
    '5 NHÓM PHÂN LOẠI DUY NHẤT:',
    '1. "toxic": CHỈ gán khi lăng mạ nặng, chửi thề phụ huynh/gia đình, miệt thị thô bỉ, đe dọa, phân biệt đối xử hoặc công kích cá nhân/Staff có ác ý thực sự.',
    '   - LƯU Ý QUAN TRỌNG (KHÔNG BẮT MÁY MÓC): Khẩu ngữ game thủ & nói bậy nhẹ mang tính cảm thán/đùa giỡn ("vcl", "vl", "vkl", "vc", "dm", "đm", "vãi", "vãi chưởng", "ngáo thế", "gà vãi", "noob", "cay vcl", "chó thật", "mất dạy kk", "cc gì thế") khi phàn nàn lag/game hoặc trêu đùa bạn bè -> BẮT BUỘC gán "clean".',
    '2. "trading_vnd": CHỈ gán khi gạ giao dịch/mua bán tài khoản, vật phẩm, xu/tiền game bằng TIỀN THẬT (VNĐ, chuyển khoản, bank, stk, momo, thẻ cào, gdtt, trung gian).',
    '   - Thảo luận giá nạp thẻ chính thức của Server, gói VIP/Rank, khuyến mãi x2/x3, webshop server KHÔNG PHẢI trading_vnd -> gán "clean".',
    '   - Mua bán/trao đổi bằng XU / VẬT PHẨM TRONG GAME ("thu all", "mua 1 viên 150k xu", "sell shard ah") KHÔNG PHẢI trading_vnd -> gán "clean".',
    '3. "drama": Tranh cãi thù địch kéo dài, xúc phạm qua lại căng thẳng nhiều tin nhắn giữa nhiều người có nguy cơ bùng phát war.',
    '4. "spam": CHỈ gán khi quảng cáo SERVER MINECRAFT KHÁC bên ngoài (IP/tên miền server đối thủ), rải link mời Discord ngoài server, rải link scam/casino/phishing hoặc flood rác hàng loạt.',
    '   - LƯU Ý QUAN TRỌNG: Nhắc tên game khác (Roblox, Valorant, Liên Quân, Genshin...), YouTuber/Streamer, gói mod/shader (YouTube, TikTok, Facebook, Modrinth, CurseForge, GitHub), bang hội/shop trong game hoặc rủ bạn bè chơi cùng mà KHÔNG chèn IP/link server đối thủ -> BẮT BUỘC gán "clean".',
    '5. "clean": Giao tiếp bình thường, khẩu ngữ gamer cảm thán nhẹ, hỏi đáp game, mua bán xu/đồ in-game, trêu đùa bạn bè hoặc trêu Bot, meme, bàn luận game khác.',
    '',
    'QUY TẮC BẢO VỆ SERVER CHÍNH CHỦ & NGUYÊN TẮC THÂN THIỆN (BẮT BUỘC TUÂN THỦ):',
    '- TÊN SERVER CHÍNH CHỦ: "iS7mc", "is7mc.net", "play.is7mc.net", "mc.is7mc.net", "is7", "is7mc.vn", tên cụm (Skyblock, SkyFree, BoxPvP, SMP, Survival, ChunkySMP, Tu Tiên, FFA) LÀ MÁY CHỦ CHÍNH CHỦ -> mọi câu nhắc/rủ vào is7mc là "clean".',
    '- LINK ẢNH & CLIP HỢP LỆ: Ảnh chụp màn hình, link ảnh (cdn.discordapp.com, imgur, ibb.co, postimg, tenor, giphy), clip/video (YouTube, TikTok, Facebook, Twitch, Medal) hoặc web mod/client Minecraft -> BẮT BUỘC gán "clean".',
    '- TRÊU ĐÙA BOT & MÃ MORSE: Nhắn đùa về bot ("bot phế", "bot ngu", "lật đổ bot", mã Morse đùa, meme) KHÔNG công kích người thật/Staff -> BẮT BUỘC gán "clean".',
    '- NGUYÊN TẮC VÀNG: "Thà bỏ sót câu mập mờ hoặc nói bậy nhẹ còn hơn xử phạt oan làm cụt hứng người chơi". Nếu không chắc chắn thật sự ác ý/quảng cáo (>= 0.96 cho spam/quảng cáo), BẮT BUỘC gán "clean".',
  ];

  const activePatterns = (Array.isArray(learnedPatterns) ? learnedPatterns : [])
    .filter((p) => p?.pattern && Number(p.confidence) >= 0.9 && isSafeLearnedPattern(p.pattern, p.category, p.confidence))
    .slice(0, 20);

  if (activePatterns.length > 0) {
    lines.push('', 'MẪU VI PHẠM ĐÃ HỌC GẦN ĐÂY (CHỈ THAM KHẢO NGỮ CẢNH, KHÔNG ÁP ĐẶT MÙ QUÁNG):');
    for (const pat of activePatterns) {
      lines.push(`- "${String(pat.pattern).slice(0, 60)}" -> ${pat.category}`);
    }
  }

  lines.push(
    '',
    'ĐỊNH DẠNG ĐẦU RA (CHỈ TRẢ VỀ DUY NHẤT 1 JSON OBJECT HỢP LỆ, KHÔNG VIẾT THÊM CHỮ NGOÀI):',
    '{"classifications":[{"id":"<message_id>","category":"toxic|trading_vnd|drama|spam|clean","confidence":0.0,"reason":"Lý do ngắn gọn bằng tiếng Việt (<120 ký tự)"}],"new_patterns":[{"pattern":"chỉ thêm cụm chửi cực nặng/RMT rõ nghĩa nhiều chữ (KHÔNG ghi tên server, tên người chơi, khẩu ngữ nhẹ, chữ bot hay ngoặc đơn)","category":"toxic|trading_vnd","confidence":0.92}]}',
  );

  return lines.join('\n');
}

export function resolveWatchdogProviderOrder(guildConfig = {}, modCfg = {}, providerStatus = null) {
  const ready = {
    minimax: Boolean(providerStatus?.providers?.minimax?.ready),
    openrouter: Boolean(providerStatus?.providers?.openrouter?.ready),
  };

  const pref = String(modCfg?.aiWatchdogProvider || 'auto').toLowerCase().trim();
  let desired;
  if (pref === 'minimax') {
    desired = ['minimax', 'openrouter'];
  } else if (pref === 'openrouter') {
    desired = ['openrouter', 'minimax'];
  } else {
    // 'auto': ưu tiên MiniMax (kiểu SkyBotNet) nếu đã cấu hình key, sau đó fallback sang OpenRouter
    desired = ready.minimax
      ? ['minimax', 'openrouter']
      : guildConfig?.aiProvider === 'minimax'
        ? ['minimax', 'openrouter']
        : ['openrouter', 'minimax'];
  }

  return desired.filter((name) => ready[name]);
}

export function parseWatchdogJsonResponse(rawText = '', allowedMessageIds = null) {
  const stripped = stripMarkdownFences(rawText);
  let parsed = null;

  try {
    parsed = JSON.parse(stripped);
  } catch {
    parsed = extractBalancedJson(stripped, '{', '}') || extractBalancedJson(stripped, '[', ']');
  }

  if (Array.isArray(parsed)) {
    parsed = { classifications: parsed, new_patterns: [] };
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('AI Watchdog không trả về JSON phân loại hợp lệ');
  }

  const rawList = Array.isArray(parsed.classifications) ? parsed.classifications : [];
  const allowedSet = allowedMessageIds instanceof Set ? allowedMessageIds : null;
  const classifications = [];
  const seenIds = new Set();

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim();
    if (!id || seenIds.has(id)) continue;
    if (allowedSet && allowedSet.size > 0 && !allowedSet.has(id)) continue;
    seenIds.add(id);
    classifications.push({
      id,
      category: normalizeCategory(item.category),
      confidence: clampConfidence(item.confidence, 0),
      reason: String(item.reason || '').replace(/\s+/g, ' ').trim().slice(0, 220),
    });
  }

  const rawPatterns = Array.isArray(parsed.new_patterns) ? parsed.new_patterns : [];
  const newPatterns = [];
  const seenPat = new Set();
  for (const pat of rawPatterns) {
    if (!pat || typeof pat !== 'object') continue;
    const pattern = String(pat.pattern || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const category = normalizeCategory(pat.category);
    const confidence = clampConfidence(pat.confidence, 0);
    if (pattern.length < 5 || pattern.length > 60 || !LEARNABLE_CATEGORIES.has(category) || confidence < 0.9) {
      continue;
    }
    if (!isSafeLearnedPattern(pattern, category, confidence)) {
      continue;
    }
    const key = `${category}:${pattern}`;
    if (seenPat.has(key)) continue;
    seenPat.add(key);
    newPatterns.push({ pattern, category, confidence });
    if (newPatterns.length >= 10) break;
  }

  return { classifications, newPatterns };
}

export function applySafetyOverrides(classifications = [], messageById = new Map(), modCfg = {}) {
  const allowedInvites = Array.isArray(modCfg?.allowedInviteCodes) ? modCfg.allowedInviteCodes : [];
  return classifications.map((item) => {
    const msg = messageById.get(item.id);
    const content = String(msg?.content || '');
    if (!content || item.category === 'clean') return item;

    if (item.category === 'trading_vnd') {
      if (looksLikeServerPriceChat(content)) {
        return {
          ...item,
          category: 'clean',
          confidence: 0.99,
          reason: 'Thảo luận giá nạp / gói ưu đãi của server',
        };
      }
      if (looksLikeInGameOnlyTrade(content) && !rmtEvidence(content)) {
        return {
          ...item,
          category: 'clean',
          confidence: 0.95,
          reason: 'Giao dịch vật phẩm/xu trong game (không dùng tiền thật)',
        };
      }
    }

    // Không bao giờ bắt nhầm tên server chính chủ iS7mc hoặc liên kết hợp lệ của server thành quảng cáo/spam
    if (
      (item.category === 'spam' || item.category === 'toxic')
      && looksLikeOfficialServerMention(content)
      && !looksLikeExternalAdOrLink(content, allowedInvites)
      && !scamEvidence(content)
      && !toxicEvidence(content)
    ) {
      return {
        ...item,
        category: 'clean',
        confidence: 0.98,
        reason: 'Nhắc tên máy chủ chính chủ iS7mc.net hợp lệ (không phải quảng cáo trái phép)',
      };
    }

    // Không xử phạt đùa giỡn về Bot hoặc tin nhắn Morse / giải trí ngắn không mang ác ý hay link lạ
    if (
      (item.category === 'spam' || item.category === 'toxic')
      && !toxicEvidence(content)
      && !scamEvidence(content)
      && !looksLikeExternalAdOrLink(content, allowedInvites)
      && looksLikeHarmlessBotOrMorseBanter(content, item.reason)
    ) {
      return {
        ...item,
        category: 'clean',
        confidence: 0.97,
        reason: 'Trêu đùa bot / giao tiếp giải trí không chứa nội dung công kích nặng hoặc quảng cáo ngoài',
      };
    }

    // Nới nhẹ quảng cáo: nếu AI gắn nhãn spam/quảng cáo nhưng không hề chứa link ngoài, IP server ngoài hay invite Discord lạ -> giữ nguyên clean
    if (
      item.category === 'spam'
      && !looksLikeExternalAdOrLink(content, allowedInvites)
      && !scamEvidence(content)
    ) {
      return {
        ...item,
        category: 'clean',
        confidence: 0.96,
        reason: 'Nhắc/bàn luận tự nhiên trong cộng đồng, không chứa link hoặc IP quảng cáo server ngoài',
      };
    }

    // Nới nhẹ thô tục cảm thán: nếu Lớp 1 không bắt từ tục nặng/công kích và tin nhắn thuộc khẩu ngữ nhẹ hoặc độ tin cậy AI < 0.93 -> bỏ qua
    if (
      item.category === 'toxic'
      && !toxicEvidence(content)
      && (item.confidence < 0.93 || looksLikeCasualGamerSlang(content, item.reason))
    ) {
      return {
        ...item,
        category: 'clean',
        confidence: 0.94,
        reason: 'Khẩu ngữ/cảm thán game thủ nhẹ nhàng theo ngữ cảnh hội thoại',
      };
    }

    return item;
  });
}

function formatBatchUserPrompt(messages = [], contextByChannel = {}) {
  const byChannel = new Map();
  for (const msg of messages) {
    const chId = String(msg.channelId || 'unknown');
    if (!byChannel.has(chId)) byChannel.set(chId, []);
    byChannel.get(chId).push(msg);
  }

  const sections = [];
  for (const [channelId, targets] of byChannel.entries()) {
    const channelName = String(targets[0]?.channelName || channelId).replace(/\s+/g, '-').slice(0, 60);
    const targetIds = new Set(targets.map((m) => String(m.id)));
    const contextRows = (Array.isArray(contextByChannel[channelId]) ? contextByChannel[channelId] : [])
      .filter((ctx) => ctx?.content && !targetIds.has(String(ctx.id)))
      .slice(-20);

    const block = [`=== Channel: #${channelName} ===`];
    if (contextRows.length > 0) {
      block.push('--- Recent conversation context ---');
      for (const ctx of contextRows) {
        const author = String(ctx.authorName || ctx.userId || 'Member').slice(0, 32);
        const text = String(ctx.content || '').replace(/\s+/g, ' ').trim().slice(0, 240);
        if (text) block.push(`${author}: ${text}`);
      }
    }
    block.push('--- Messages to classify ---');
    for (const msg of targets) {
      const author = String(msg.authorName || msg.userId || 'Member').slice(0, 32);
      const text = String(msg.content || '').replace(/\s+/g, ' ').trim().slice(0, 500);
      block.push(`[ID:${msg.id}] ${author}: ${text}`);
    }
    sections.push(block.join('\n'));
  }

  return sections.join('\n\n');
}

export async function classifyWatchdogBatch({
  guildConfig = {},
  messages = [],
  contextByChannel = {},
  adminInitiated = false,
  throwOnError = false,
} = {}) {
  const modCfg = normalizeModerationConfig(guildConfig?.moderationConfig);

  if (!adminInitiated && isAdminAiOnly(guildConfig)) {
    return {
      skipped: 'ai_admin_only',
      provider: null,
      model: null,
      latencyMs: 0,
      usage: null,
      classifications: [],
      newPatterns: [],
    };
  }

  const normalizedTargets = (Array.isArray(messages) ? messages : [])
    .filter((m) => m?.id && String(m.content || '').trim().length > 0)
    .slice(0, 35)
    .map((m) => ({
      id: String(m.id),
      channelId: String(m.channelId || 'unknown'),
      channelName: String(m.channelName || 'chat'),
      userId: String(m.userId || ''),
      authorName: String(m.authorName || 'Player'),
      content: String(m.content || ''),
    }));

  if (normalizedTargets.length === 0) {
    return {
      skipped: 'empty_batch',
      provider: null,
      model: null,
      latencyMs: 0,
      usage: null,
      classifications: [],
      newPatterns: [],
    };
  }

  const providerStatus = await getAiProviderStatus(guildConfig);
  const providerOrder = resolveWatchdogProviderOrder(guildConfig, modCfg, providerStatus);

  if (providerOrder.length === 0) {
    return {
      skipped: 'no_provider_configured',
      provider: null,
      model: null,
      latencyMs: 0,
      usage: null,
      classifications: [],
      newPatterns: [],
    };
  }

  const systemPrompt = buildWatchdogSystemPrompt(modCfg.learnedPatterns);
  const userPrompt = formatBatchUserPrompt(normalizedTargets, contextByChannel);
  const allowedIds = new Set(normalizedTargets.map((m) => m.id));
  const messageById = new Map(normalizedTargets.map((m) => [m.id, m]));
  const purpose = adminInitiated ? 'admin-watchdog-test' : 'moderation';

  let lastError = null;
  for (const provider of providerOrder) {
    try {
      const completion = await requestAiCompletion({
        config: { ...guildConfig, aiProvider: provider },
        purpose,
        instructions: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
        schema: null,
        maxTokens: 2400,
        temperature: 0.05,
        timeoutMs: 20_000,
        retries: 0,
        disableReasoning: true,
      });

      const parsed = parseWatchdogJsonResponse(completion.text, allowedIds);
      const safeClassifications = applySafetyOverrides(parsed.classifications, messageById, modCfg);

      return {
        skipped: null,
        provider: completion.provider || provider,
        model: completion.modelUsed || completion.model,
        latencyMs: completion.latencyMs || 0,
        usage: completion.usage || null,
        classifications: safeClassifications,
        newPatterns: parsed.newPatterns,
      };
    } catch (error) {
      lastError = error;
    }
  }

  if (throwOnError && lastError) throw lastError;
  return {
    skipped: 'provider_error',
    error: lastError?.message || 'Không nhận được phản hồi hợp lệ từ AI Watchdog',
    provider: null,
    model: null,
    latencyMs: 0,
    usage: null,
    classifications: [],
    newPatterns: [],
  };
}

export async function confirmHackedSpamWithAi({
  guildConfig = {},
  messages = [],
  userTag = 'Member',
  adminInitiated = false,
} = {}) {
  const modCfg = normalizeModerationConfig(guildConfig?.moderationConfig);
  if (!adminInitiated && isAdminAiOnly(guildConfig)) {
    return { skipped: 'ai_admin_only', isHackedSpam: false, confidence: 0, reason: '', provider: null, model: null };
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    return { skipped: 'empty_batch', isHackedSpam: false, confidence: 0, reason: '', provider: null, model: null };
  }

  const providerStatus = await getAiProviderStatus(guildConfig);
  const providerOrder = resolveWatchdogProviderOrder(guildConfig, modCfg, providerStatus);
  if (providerOrder.length === 0) {
    return { skipped: 'no_provider_configured', isHackedSpam: false, confidence: 0, reason: '', provider: null, model: null };
  }

  const summary = messages.slice(-8).map((m, idx) => (
    `${idx + 1}. [#${String(m.channelName || m.channelId || 'chat').slice(0, 40)}] "${String(m.content || '').slice(0, 260)}" (attachments: ${Number(m.attachmentCount) || 0})`
  )).join('\n');

  const instructions = [
    'Bạn là hệ thống phát hiện tài khoản Discord bị hack phát tán link lừa đảo/casino/ảnh scam hàng loạt (SkyBotNet HackedSpamDetector).',
    'Hãy phân tích chuỗi tin nhắn của một tài khoản vừa gửi qua nhiều kênh liên tiếp.',
    'Trả về DUY NHẤT JSON: {"is_hacked_spam": true|false, "confidence": 0.0, "reason": "Lý do ngắn gọn tiếng Việt"}',
  ].join('\n');

  for (const provider of providerOrder) {
    try {
      const completion = await requestAiCompletion({
        config: { ...guildConfig, aiProvider: provider },
        purpose: adminInitiated ? 'admin-watchdog-test' : 'moderation',
        instructions,
        messages: [{ role: 'user', content: `Tài khoản: ${userTag}\nChuỗi tin nhắn gần đây:\n${summary}` }],
        schema: null,
        maxTokens: 1024,
        temperature: 0.05,
        timeoutMs: 18_000,
        retries: 0,
        disableReasoning: true,
      });

      const parsed = extractBalancedJson(stripMarkdownFences(completion.text), '{', '}');
      if (!parsed || typeof parsed !== 'object') continue;
      const confidence = clampConfidence(parsed.confidence, 0);
      const flagged = parsed.is_hacked_spam === true && confidence >= 0.85;
      return {
        skipped: null,
        isHackedSpam: flagged,
        confidence,
        reason: String(parsed.reason || '').slice(0, 220),
        provider: completion.provider || provider,
        model: completion.modelUsed || completion.model,
      };
    } catch {
      // Thử provider dự phòng kế tiếp nếu có
    }
  }

  return { skipped: 'provider_error', isHackedSpam: false, confidence: 0, reason: '', provider: null, model: null };
}
