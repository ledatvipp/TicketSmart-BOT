const ZERO_WIDTH_AND_MARKS_RE = /[\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF\u00AD\u034F\u180E\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF]/g;

// Bảng ánh xạ chữ đồng hình (Cyrillic/Greek), Small Caps (ᴀᴅᴍɪɴ...) và ký tự vòng tròn thường dùng trên Discord.
const STYLIZED_CHAR_MAP = Object.freeze({
  // Cyrillic & Greek homoglyphs
  а: 'a', е: 'e', і: 'i', ї: 'i', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x',
  к: 'k', м: 'm', т: 't', в: 'b', н: 'h', ѕ: 's', ј: 'j', ԁ: 'd', ԛ: 'q',
  п: 'n', г: 'r', л: 'l', ф: 'f',
  α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', μ: 'm', ν: 'v', ο: 'o', ρ: 'p', τ: 't', χ: 'x', υ: 'y',
  // Small Caps Unicode
  ᴀ: 'a', ʙ: 'b', ᴄ: 'c', ᴅ: 'd', ᴇ: 'e', ғ: 'f', ꜰ: 'f', ɢ: 'g', ʜ: 'h', ɪ: 'i',
  ᴊ: 'j', ᴋ: 'k', ʟ: 'l', ᴍ: 'm', ɴ: 'n', ᴏ: 'o', ᴘ: 'p', ǫ: 'q', ʀ: 'r', ꜱ: 's',
  ᴛ: 't', ᴜ: 'u', ᴠ: 'v', ᴡ: 'w', ʏ: 'y', ᴢ: 'z',
  // Circled letters (ký tự Symbol cần bọc nháy đơn làm key JS hợp lệ)
  'ⓐ': 'a', 'ⓑ': 'b', 'ⓒ': 'c', 'ⓓ': 'd', 'ⓔ': 'e', 'ⓕ': 'f', 'ⓖ': 'g', 'ⓗ': 'h', 'ⓘ': 'i', 'ⓙ': 'j',
  'ⓚ': 'k', 'ⓛ': 'l', 'ⓜ': 'm', 'ⓝ': 'n', 'ⓞ': 'o', 'ⓟ': 'p', 'ⓠ': 'q', 'ⓡ': 'r', 'ⓢ': 's', 'ⓣ': 't',
  'ⓤ': 'u', 'ⓥ': 'v', 'ⓦ': 'w', 'ⓧ': 'x', 'ⓨ': 'y', 'ⓩ': 'z',
  // Superscript / modifier common lookalikes
  ᵃ: 'a', ᵇ: 'b', ᶜ: 'c', ᵈ: 'd', ᵉ: 'e', ᶠ: 'f', ᵍ: 'g', ʰ: 'h', ⁱ: 'i', ʲ: 'j',
  ᵏ: 'k', ˡ: 'l', ᵐ: 'm', ⁿ: 'n', ᵒ: 'o', ᵖ: 'p', ʳ: 'r', ˢ: 's', ᵗ: 't', ᵘ: 'u',
  ᵛ: 'v', ʷ: 'w', ˣ: 'x', ʸ: 'y', ᶻ: 'z',
});

const STYLIZED_CHAR_RE = new RegExp(`[${Object.keys(STYLIZED_CHAR_MAP).join('')}]`, 'gu');

const LEET_CHAR_MAP = Object.freeze({
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  '$': 's',
  '!': 'i',
});

// Tầng 1: Danh xưng quản trị rõ ràng (match theo token ranh giới chuẩn, bao gồm PascalCase & số-chữ).
// Lưu ý: KHÔNG đưa "support" và "dev" vào bộ chặn mặc định theo yêu cầu vận hành.
export const STRONG_ROLE_RULES = Object.freeze([
  { id: 'admin', label: 'ADMIN', pattern: /\b(admin|administrator|sysadmin|superadmin)\b/i },
  { id: 'helper', label: 'HELPER', pattern: /\bhelper\b/i },
  { id: 'police', label: 'POLICE', pattern: /\b(police|canh sat)\b/i },
  { id: 'quan_ly', label: 'QUẢN LÝ', pattern: /\b(quan ly|quanly|quan tri|quan tri vien|ban quan tri)\b/i },
  { id: 'owner', label: 'OWNER', pattern: /\b(owner|co owner|founder|co founder)\b/i },
  { id: 'staff', label: 'STAFF', pattern: /\b(staff|moderator|gamemaster|game master)\b/i },
  { id: 'bqt', label: 'BAN QUẢN TRỊ', pattern: /\b(bqt|chu server|chu sv|giam sat|tuan tra|thu ky|dieu hanh)\b/i },
]);

// Tầng 1B: Các danh xưng rất đặc thù ghép dính chữ thường (vd "justafooladmin", "adminserver", "helpervn").
const COMPOUND_SUFFIX_PREFIX_RULES = Object.freeze([
  { id: 'admin_compound', label: 'ADMIN', pattern: /\b(?:[a-z0-9]*admin|admin[a-z0-9]*)\b/i },
  { id: 'helper_compound', label: 'HELPER', pattern: /\b(?:[a-z0-9]*helper|helper[a-z0-9]*)\b/i },
  { id: 'police_compound', label: 'POLICE', pattern: /\b(?:[a-z0-9]*police|police[a-z0-9]*)\b/i },
  { id: 'quanly_compound', label: 'QUẢN LÝ', pattern: /\b(?:[a-z0-9]*quanly|quanly[a-z0-9]*)\b/i },
]);

// Tầng 2: Từ viết tắt dễ trùng tên game thủ (CHỈ chặn khi đứng riêng thành từ/ngoặc hoặc đi cùng từ khóa server/cụm).
// Tránh tuyệt đối nhận nhầm: Badmanshot ("adm"), SangGM/Ttcgm ("gm"), Shadow ("ad"), Modern/Modpack ("mod").
const CONTEXT_ABBREV_RULES = Object.freeze([
  {
    id: 'abbrev_standalone',
    label: 'Chức danh viết tắt (AD / MOD / GM)',
    pattern: /^\s*(?:ad|adm|mod|smod|tmod|gm)\s*$/i,
  },
  {
    id: 'abbrev_tagged',
    label: 'Thẻ chức danh ([AD] / [MOD] / [GM])',
    pattern: /(?:^|[\s[\](){}|<>•·\-_.,])(?:\[\s*(?:ad|adm|mod|smod|tmod|gm)\s*\]|\(\s*(?:ad|adm|mod|smod|tmod|gm)\s*\)|\|\s*(?:ad|adm|mod|smod|tmod|gm)\s*\|)(?=$|[\s[\](){}|<>•·\-_.,])/i,
  },
  {
    id: 'abbrev_server_context',
    label: 'Chức danh gắn tên Server / Cụm',
    pattern: /\b(?:(?:ad|adm|mod|smod|tmod|gm)\s+(?:server|sv|sever|is7|is7mc|network|chinh chu|smp|skyblock|skyfree|survival|boxpvp|tutien|tu tien|ffa|chunkysmp)|(?:server|sv|is7|is7mc|network|smp|skyblock|skyfree|survival|boxpvp|tutien|ffa|chunkysmp)\s+(?:ad|adm|mod|smod|tmod|gm))\b/i,
  },
]);

// Tầng 3: Mạo danh thương hiệu bot / hệ thống chính thức của server.
const BRAND_IMPERSONATION_RULES = Object.freeze([
  {
    id: 'official_brand',
    label: 'Mạo danh Bot / Hệ thống iS7mc',
    pattern: /\b(is7mc network|is7mc bot|is7mc official|is7mc staff|is7mc admin|is7 network|discord moderator|he thong is7mc)\b/i,
  },
]);

function foldVietnamese(text = '') {
  return String(text || '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(ZERO_WIDTH_AND_MARKS_RE, '');
}

function replaceStylizedChars(text = '') {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(STYLIZED_CHAR_RE, (ch) => STYLIZED_CHAR_MAP[ch] || ch);
}

function splitCamelOnly(text = '') {
  return String(text || '')
    .replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2')
    .replace(/([\p{Lu}]+)([\p{Lu}][\p{Ll}])/gu, '$1 $2');
}

function splitCamelAndDigits(text = '') {
  return splitCamelOnly(text)
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-zA-Z])/g, '$1 $2');
}

function collapseSpacedLetters(text = '') {
  // Gộp cụm >= 4 chữ cái đơn tách rời nhau: "a d m i n" -> "admin", "q u a n  l y" -> "quanly"
  let current = String(text || '');
  let previous;
  do {
    previous = current;
    current = current.replace(
      /(^|[\s._\-|[\]()/•·*])([a-z0-9](?:[\s._\-|•·*]+[a-z0-9]){3,})(?=$|[\s._\-|[\]()/•·*])/gi,
      (_, prefix, group) => `${prefix}${group.replace(/[\s._\-|•·*]+/g, '')}`,
    );
  } while (current !== previous);
  return current;
}

function foldLeetspeak(text = '') {
  return String(text || '').replace(/[013457@$!]/g, (ch) => LEET_CHAR_MAP[ch] || ch);
}

function normalizeToTokens(text = '') {
  return String(text || '')
    .replace(/[^a-z0-9]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Chuẩn hóa một chuỗi tên thành các biến thể phục vụ nhận diện giả danh.
 */
export function normalizeIdentityText(raw = '') {
  const input = String(raw || '').replace(/[\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF\u00AD\u034F\u180E]/g, '').trim();
  if (!input) {
    return {
      raw: '',
      taggedFolded: '',
      spacedTokens: '',
      collapsedTokens: '',
      leetTokens: '',
    };
  }

  // Bảo toàn ranh giới CamelCase trước khi hạ chữ thường để bắt "BoAdmin", "AdminServer"
  const nfkcInput = input.normalize('NFKC');
  const boundarySplit = splitCamelAndDigits(nfkcInput);
  const boundaryFolded = foldVietnamese(replaceStylizedChars(boundarySplit));
  const rawFolded = foldVietnamese(replaceStylizedChars(nfkcInput));
  const leetCamelFolded = foldVietnamese(foldLeetspeak(replaceStylizedChars(splitCamelOnly(nfkcInput))));

  const spacedTokens = normalizeToTokens(boundaryFolded);
  const collapsedTokens = normalizeToTokens(collapseSpacedLetters(boundaryFolded));
  const collapsedRawTokens = normalizeToTokens(collapseSpacedLetters(rawFolded));
  const leetTokens = normalizeToTokens(collapseSpacedLetters(leetCamelFolded));

  return {
    raw: input,
    taggedFolded: boundaryFolded,
    spacedTokens,
    collapsedTokens: collapsedTokens || collapsedRawTokens,
    collapsedRawTokens,
    compactJoined: collapsedRawTokens.replace(/\s+/g, ''),
    leetTokens,
  };
}

function escapeRegExp(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildCustomTermMatcher(rawTerm) {
  const tokens = normalizeToTokens(foldVietnamese(replaceStylizedChars(rawTerm)));
  if (tokens.length < 2) return null;
  return {
    term: tokens,
    re: new RegExp(`(?:^|\\s)${escapeRegExp(tokens).replace(/\s+/g, '\\s+')}(?=\\s|$)`, 'i'),
  };
}

/**
 * Kiểm tra một chuỗi tên đơn lẻ có chứa danh xưng giả danh Staff hay không.
 */
export function evaluateSingleIdentityName(rawName, config = {}) {
  const forms = normalizeIdentityText(rawName);
  if (!forms.spacedTokens && !forms.leetTokens) {
    return { blocked: false, ruleId: null, matchedLabel: null, reason: null, forms };
  }

  // Kiểm tra ngoại lệ cho phép do admin cấu hình
  const allowedMatchers = (Array.isArray(config?.allowedNameTerms) ? config.allowedNameTerms : [])
    .map(buildCustomTermMatcher)
    .filter(Boolean);
  for (const allow of allowedMatchers) {
    if (
      allow.re.test(forms.spacedTokens)
      || allow.re.test(forms.collapsedTokens)
      || allow.re.test(forms.collapsedRawTokens)
      || allow.re.test(forms.compactJoined)
    ) {
      return { blocked: false, ruleId: null, matchedLabel: null, reason: null, forms };
    }
  }

  // Từ khóa cấm tùy chỉnh do admin thêm
  const customBlockedMatchers = (Array.isArray(config?.blockedNameTerms) ? config.blockedNameTerms : [])
    .map(buildCustomTermMatcher)
    .filter(Boolean);
  for (const custom of customBlockedMatchers) {
    if (
      custom.re.test(forms.spacedTokens)
      || custom.re.test(forms.collapsedTokens)
      || (custom.term.length >= 4 && custom.re.test(forms.leetTokens))
    ) {
      return {
        blocked: true,
        ruleId: `custom:${custom.term}`,
        matchedLabel: custom.term.toUpperCase(),
        reason: `Tên chứa từ khóa quản trị bị cấm tùy chỉnh ("${custom.term}")`,
        forms,
      };
    }
  }

  // Tầng 1: Danh xưng Staff đầy đủ (kiểm tra trên token đã tách ranh giới + gộp giãn cách)
  for (const rule of STRONG_ROLE_RULES) {
    if (rule.pattern.test(forms.spacedTokens) || rule.pattern.test(forms.collapsedTokens)) {
      return {
        blocked: true,
        ruleId: rule.id,
        matchedLabel: rule.label,
        reason: `Tên chứa danh xưng dễ gây hiểu nhầm thuộc đội ngũ quản trị (${rule.label})`,
        forms,
      };
    }
  }

  // Tầng 1 + Leetspeak (chỉ áp dụng với từ >= 4 ký tự trong biến thể leet để tránh nhiễu số ngắn)
  for (const rule of STRONG_ROLE_RULES) {
    if (rule.id === 'bqt') continue;
    if (rule.pattern.test(forms.leetTokens)) {
      return {
        blocked: true,
        ruleId: `${rule.id}_leet`,
        matchedLabel: rule.label,
        reason: `Tên sử dụng ký tự thay thế để giả danh danh xưng quản trị (${rule.label})`,
        forms,
      };
    }
  }

  // Tầng 1B: Dạng viết liền không viết hoa giữa từ ("adminserver", "justafooladmin", "helpervn")
  for (const rule of COMPOUND_SUFFIX_PREFIX_RULES) {
    if (rule.pattern.test(forms.collapsedRawTokens) || rule.pattern.test(forms.collapsedTokens)) {
      return {
        blocked: true,
        ruleId: rule.id,
        matchedLabel: rule.label,
        reason: `Tên ghép chứa danh xưng quản trị dễ gây hiểu nhầm (${rule.label})`,
        forms,
      };
    }
  }

  // Tầng 2: Từ viết tắt dễ trùng tên thường (chỉ chặn khi đứng riêng / gắn ngoặc / kèm ngữ cảnh server)
  for (const rule of CONTEXT_ABBREV_RULES) {
    const targetText = rule.id === 'abbrev_tagged' ? forms.taggedFolded : forms.spacedTokens;
    if (
      rule.pattern.test(targetText)
      || (rule.id !== 'abbrev_tagged' && (rule.pattern.test(forms.collapsedTokens) || rule.pattern.test(forms.collapsedRawTokens)))
    ) {
      return {
        blocked: true,
        ruleId: rule.id,
        matchedLabel: rule.label,
        reason: `Tên gắn nhãn hoặc ngữ cảnh chức danh quản trị (${rule.label})`,
        forms,
      };
    }
  }

  // Tầng 3: Mạo danh bot / hệ thống server
  for (const rule of BRAND_IMPERSONATION_RULES) {
    if (
      rule.pattern.test(forms.spacedTokens)
      || rule.pattern.test(forms.collapsedTokens)
      || rule.pattern.test(forms.collapsedRawTokens)
      || rule.pattern.test(forms.leetTokens)
    ) {
      return {
        blocked: true,
        ruleId: rule.id,
        matchedLabel: rule.label,
        reason: 'Tên gây hiểu nhầm là bot hoặc hệ thống chính thức của máy chủ',
        forms,
      };
    }
  }

  return { blocked: false, ruleId: null, matchedLabel: null, reason: null, forms };
}

/**
 * Kiểm tra toàn bộ bề mặt tên hiển thị của thành viên Discord (nickname -> displayName/globalName -> username).
 */
export function inspectMemberIdentity(
  { nickname = null, globalName = null, username = null } = {},
  config = {},
) {
  const nickEval = nickname ? evaluateSingleIdentityName(nickname, config) : { blocked: false };
  const globalEval = globalName ? evaluateSingleIdentityName(globalName, config) : { blocked: false };
  const userEval = username ? evaluateSingleIdentityName(username, config) : { blocked: false };

  const visibleValue = nickname || globalName || username || '';
  const activeViolation = nickEval.blocked
    ? { field: 'nickname', value: nickname, ...nickEval }
    : !nickname && globalEval.blocked
      ? { field: 'globalName', value: globalName, ...globalEval }
      : !nickname && !globalName && userEval.blocked
        ? { field: 'username', value: username, ...userEval }
        : null;

  return {
    blocked: Boolean(activeViolation),
    activeField: activeViolation?.field || null,
    activeValue: activeViolation?.value || visibleValue,
    matchedLabel: activeViolation?.matchedLabel || null,
    ruleId: activeViolation?.ruleId || null,
    reason: activeViolation?.reason || null,
    profileBlocked: Boolean(globalEval.blocked || userEval.blocked),
    nickBlocked: nickEval.blocked,
    globalBlocked: globalEval.blocked,
    userBlocked: userEval.blocked,
  };
}

/**
 * Chọn nickname thay thế an toàn sau khi chặn tên giả danh:
 * 1. Nếu beforeNickname tồn tại và sạch -> hoàn tác về beforeNickname.
 * 2. Nếu globalName và username đều sạch -> trả về null (xóa nickname).
 * 3. Nếu globalName hoặc username cũng vi phạm -> đặt "<prefix> #<4 số cuối ID>".
 */
export function resolveSafeFallbackNickname(
  { userId = '', beforeNickname = null, globalName = null, username = null } = {},
  config = {},
) {
  if (beforeNickname && !evaluateSingleIdentityName(beforeNickname, config).blocked) {
    return String(beforeNickname).slice(0, 32);
  }

  // Discord hiển thị globalName nếu có, ngược lại mới fallback sang username.
  // Nếu bề mặt profile sẽ hiển thị khi xóa nickname là sạch -> xóa hẳn nickname (null).
  const visibleProfileName = globalName || username || '';
  const profileUnsafe = Boolean(visibleProfileName && evaluateSingleIdentityName(visibleProfileName, config).blocked);
  if (!profileUnsafe) {
    return null;
  }

  const rawPrefix = String(config?.impersonationFallbackPrefix || 'Thành viên').replace(/\s+/g, ' ').trim();
  const safePrefix = rawPrefix && !evaluateSingleIdentityName(rawPrefix, config).blocked
    ? rawPrefix.slice(0, 20)
    : 'Thành viên';
  const suffix = String(userId || '0000').slice(-4).padStart(4, '0');
  return `${safePrefix} #${suffix}`.slice(0, 32);
}
