const WATCHDOG_AI_PROVIDERS = new Set(['auto', 'minimax', 'openrouter']);
const LEARNED_PATTERN_CATEGORIES = new Set(['toxic', 'trading_vnd', 'drama', 'spam']);
const OFFICIAL_SERVER_PROTECTED_RE = /(?:^|[^\p{L}\p{N}])(is7mc(?:\.(?:net|vn))?|is7|play\.is7mc\.net|mc\.is7mc\.net|store\.is7mc\.net|skyblock|skyfree|boxpvp|chunkysmp|tutien|tu\s*tien)(?=$|[^\p{L}\p{N}])/iu;
const UNSAFE_LEARNED_PATTERN_RE = /(?:\(|\)|\/|morse|quảng\s*cáo|lật\s*đổ|diệt\s*hạ|diệt\s*bot|\bbot\b|meobeo|warning|check\s*dm|lạm\s*dụng|thiếu\s*nghĩa)/iu;
const MILD_GAMER_SLANG_ONLY_RE = /^(?:vcl+|vl+|vkl+|vc|dm|đm|dcm|cc|cl|vãi|vai|ngáo|ngao|ngu|gà|ga|noob|lag|phế|phe|cay|lỗi|loi|chán|chan|haha+|hihi+|kaka+)(?:\s+(?:quá|qua|thế|the|vậy|vay|thật|that|luôn|luon|ơi|oi|ạ|a|nhỉ|nhi|á|kk+|haha+))*$/iu;
const NICKNAME_ONLY_PATTERN_RE = /^(?:thg|thằng|thk|tk|em|bạn|ban|ông|ong|th)\s+[\p{L}\p{N}_]{2,14}$/iu;
const RMT_EXPLICIT_HINT_RE = /\b(vn[dđ]|bank|chuyển\s*khoản|chuyen\s*khoan|ck|momo|zalopay|atm|stk|thẻ\s*cào|the\s*cao|card|gdtt|trung\s*gian|ban\s*acc|bán\s*acc|mua\s*acc|pass\s*acc)\b/iu;

export function isSafeLearnedPattern(rawPattern = '', category = '', confidence = 0.9) {
  const pattern = String(rawPattern || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const cat = String(category || '').toLowerCase().trim();
  const conf = Number(confidence);
  if (pattern.length < 5 || pattern.length > 60 || !LEARNED_PATTERN_CATEGORIES.has(cat)) return false;
  if (Number.isFinite(conf) && conf < 0.88) return false;
  if (OFFICIAL_SERVER_PROTECTED_RE.test(pattern)) return false;
  if (UNSAFE_LEARNED_PATTERN_RE.test(pattern)) return false;
  if (MILD_GAMER_SLANG_ONLY_RE.test(pattern)) return false;
  const words = pattern.split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  if (NICKNAME_ONLY_PATTERN_RE.test(pattern) && !/\b(ngu+|ngoo+|chó|cho|lồn|lon|loz|cặc|cac|cak|buồi|buoi|đĩ|di|phò|pho|rác|rac|vật|vat|cứt|cut)\b/iu.test(pattern)) {
    return false;
  }
  if (cat === 'trading_vnd' && !RMT_EXPLICIT_HINT_RE.test(pattern)) return false;
  if (cat === 'spam' && !/(https?:\/\/|discord\.gg|\.com\b|\.xyz\b|casino|nitro|airdrop)/i.test(pattern)) return false;
  return true;
}

export const MODERATION_DEFAULTS = Object.freeze({
  version: 1, enabled: false, channelIds: [], logChannelId: null, exemptRoleIds: [],
  blockedDomains: [], allowedInviteCodes: [], blockExternalInvites: true, aiEnabled: false, remindersEnabled: true, autoDeleteSpam: true,
  autoTimeoutSpam: false, slowmodeEnabled: false, spamSimilarity: 0.9, spamConfidence: 0.95,
  reviewConfidence: 0.8, incidentQuietSeconds: 60, evidenceRetentionDays: 30, metadataRetentionDays: 90,
  antiToxicEnabled: true, antiWarEnabled: false, autoDeleteToxic: false, blockedKeywords: [],
  warSlowmodeSeconds: 15, warTriggerCount: 4,
  unverifiedChatCooldownEnabled: true, unverifiedChatCooldownSeconds: 15,
  antiImpersonationEnabled: true, antiImpersonationNotifyUser: true, impersonationFallbackPrefix: 'Thành viên',
  blockedNameTerms: [], allowedNameTerms: [],
  aiWatchdogEnabled: true, aiWatchdogProvider: 'auto', aiWatchdogMinConfidence: 0.90,
  aiWatchdogStrikeConfidence: 0.96, aiHackedSpamEnabled: true, learnedPatterns: [],
});
export const validId = (value) => typeof value === 'string' && /^\d{15,22}$/.test(value);
export const DEFAULT_MODERATION_CONFIG = MODERATION_DEFAULTS;
export function parseJson(raw, fallback = {}) { try { return typeof raw === 'string' ? JSON.parse(raw) : raw ?? fallback; } catch { return fallback; } }

function normalizeConfidence(value, min, max, fallback) {
  const num = Number(value);
  if (typeof value === 'number' && Number.isFinite(num) && num >= min && num <= max) {
    return Number(num.toFixed(2));
  }
  return fallback;
}

function normalizeLearnedPatterns(rawPatterns) {
  if (!Array.isArray(rawPatterns)) return [];
  const seen = new Set();
  const normalized = [];
  for (const entry of rawPatterns) {
    if (!entry || typeof entry !== 'object') continue;
    const pattern = String(entry.pattern || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const category = String(entry.category || '').toLowerCase().trim();
    const conf = normalizeConfidence(entry.confidence, 0.5, 1, 0.85);
    if (!isSafeLearnedPattern(pattern, category, conf)) continue;
    const dedupeKey = `${category}:${pattern}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    normalized.push({
      pattern,
      category,
      confidence: conf,
    });
    if (normalized.length >= 40) break;
  }
  return normalized;
}

export function normalizeModerationConfig(raw) {
  const value = parseJson(raw);
  const cfg = { ...MODERATION_DEFAULTS };
  for (const key of ['enabled', 'blockExternalInvites', 'aiEnabled', 'remindersEnabled', 'autoDeleteSpam', 'autoTimeoutSpam', 'slowmodeEnabled', 'antiToxicEnabled', 'antiWarEnabled', 'autoDeleteToxic', 'unverifiedChatCooldownEnabled', 'antiImpersonationEnabled', 'antiImpersonationNotifyUser', 'aiWatchdogEnabled', 'aiHackedSpamEnabled']) cfg[key] = typeof value?.[key] === 'boolean' ? value[key] : cfg[key];
  for (const key of ['channelIds', 'exemptRoleIds']) cfg[key] = [...new Set((Array.isArray(value?.[key]) ? value[key] : []).filter(validId))].slice(0, 100);
  cfg.logChannelId = validId(value?.logChannelId) ? value.logChannelId : null;
  cfg.allowedInviteCodes = [...new Set((Array.isArray(value?.allowedInviteCodes) ? value.allowedInviteCodes : []).filter(v => typeof v === 'string' && /^[A-Za-z0-9_-]{2,100}$/.test(v)))].slice(0, 100);
  cfg.blockedDomains = [...new Set((Array.isArray(value?.blockedDomains) ? value.blockedDomains : []).map((v) => String(v).toLowerCase().trim()).filter((v) => /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(v)))].slice(0, 100);
  cfg.blockedKeywords = [...new Set((Array.isArray(value?.blockedKeywords) ? value.blockedKeywords : []).map((v) => String(v).toLowerCase().trim()).filter((v) => v.length >= 2 && v.length <= 80))].slice(0, 200);
  cfg.blockedNameTerms = [...new Set((Array.isArray(value?.blockedNameTerms) ? value.blockedNameTerms : []).map((v) => String(v).toLowerCase().replace(/\s+/g, ' ').trim()).filter((v) => v.length >= 2 && v.length <= 40))].slice(0, 100);
  cfg.allowedNameTerms = [...new Set((Array.isArray(value?.allowedNameTerms) ? value.allowedNameTerms : []).map((v) => String(v).toLowerCase().replace(/\s+/g, ' ').trim()).filter((v) => v.length >= 2 && v.length <= 40))].slice(0, 100);
  const rawPrefix = String(value?.impersonationFallbackPrefix ?? '').replace(/\s+/g, ' ').trim();
  cfg.impersonationFallbackPrefix = rawPrefix.length >= 2 && rawPrefix.length <= 20 ? rawPrefix : MODERATION_DEFAULTS.impersonationFallbackPrefix;
  cfg.warSlowmodeSeconds = Number.isInteger(value?.warSlowmodeSeconds) && value.warSlowmodeSeconds >= 5 && value.warSlowmodeSeconds <= 120 ? value.warSlowmodeSeconds : MODERATION_DEFAULTS.warSlowmodeSeconds;
  cfg.warTriggerCount = Number.isInteger(value?.warTriggerCount) && value.warTriggerCount >= 3 && value.warTriggerCount <= 20 ? value.warTriggerCount : MODERATION_DEFAULTS.warTriggerCount;
  cfg.unverifiedChatCooldownSeconds = Number.isInteger(value?.unverifiedChatCooldownSeconds) && value.unverifiedChatCooldownSeconds >= 0 && value.unverifiedChatCooldownSeconds <= 300 ? value.unverifiedChatCooldownSeconds : MODERATION_DEFAULTS.unverifiedChatCooldownSeconds;
  const provider = String(value?.aiWatchdogProvider || '').toLowerCase().trim();
  cfg.aiWatchdogProvider = WATCHDOG_AI_PROVIDERS.has(provider) ? provider : MODERATION_DEFAULTS.aiWatchdogProvider;
  cfg.aiWatchdogMinConfidence = normalizeConfidence(value?.aiWatchdogMinConfidence, 0.55, 0.98, MODERATION_DEFAULTS.aiWatchdogMinConfidence);
  cfg.aiWatchdogStrikeConfidence = Math.max(
    cfg.aiWatchdogMinConfidence,
    normalizeConfidence(value?.aiWatchdogStrikeConfidence, 0.65, 0.99, MODERATION_DEFAULTS.aiWatchdogStrikeConfidence),
  );
  cfg.learnedPatterns = normalizeLearnedPatterns(value?.learnedPatterns);
  return cfg;
}
