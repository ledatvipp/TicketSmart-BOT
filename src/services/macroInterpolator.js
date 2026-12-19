/**
 * Dynamic Canned Macros Interpolation Engine (Feature 9)
 *
 * Pure ES Module, zero external dependencies.
 * Provides safe, single-pass variable interpolation with mass-mention protection
 * and multi-platform formatting (Discord, Web, Plain).
 */

export const AVAILABLE_MACRO_TAGS = Object.freeze([
  { tag: '{user}', description: 'Đề cập người tạo ticket (Discord: <@id>, Web: @tên, Plain: tên)' },
  { tag: '{user.id}', description: 'Discord ID của người tạo ticket' },
  { tag: '{user.name}', description: 'Tên hiển thị của người tạo ticket' },
  { tag: '{staff}', description: 'Đề cập nhân sự xử lý (Discord: <@id>, Web: @tên, Plain: tên)' },
  { tag: '{staff.id}', description: 'Discord ID của nhân sự xử lý' },
  { tag: '{staff.name}', description: 'Tên hiển thị của nhân sự xử lý' },
  { tag: '{ticketNum}', description: 'Số thứ tự ticket định dạng 4 chữ số (vd: 0042)' },
  { tag: '{cluster}', description: 'Tên cụm máy chủ hoặc danh mục ticket' },
  { tag: '{option}', description: 'Tên loại yêu cầu hỗ trợ (option)' },
  { tag: '{priority}', description: 'Mức độ ưu tiên của ticket (LOW, NORMAL, HIGH, URGENT)' },
  { tag: '{serverIp}', description: 'Địa chỉ IP hoặc tên miền kết nối máy chủ' },
  { tag: '{createdAt}', description: 'Thời điểm tạo ticket theo định dạng nền tảng' },
  { tag: '{channel}', description: 'Kênh ticket (Discord: <#id>, Web/Plain: id)' },
  { tag: '{status}', description: 'Trạng thái hiện tại của ticket (OPEN, CLAIMED, CLOSED...)' },
  { tag: '{form.<fieldId>}', description: 'Giá trị trả lời biểu mẫu theo mã trường (vd: {form.ign}, {form.reason})' },
]);

/**
 * Sanitize mass mentions to prevent accidental @everyone or @here pings,
 * preserving original character casing.
 *
 * @param {string} text
 * @returns {string}
 */
export function cleanMentions(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/@everyone/gi, (match) => match[0] + '\u200b' + match.slice(1))
    .replace(/@here/gi, (match) => match[0] + '\u200b' + match.slice(1));
}

/**
 * Extract all `{tag}` occurrences from a template string.
 *
 * @param {string} template
 * @returns {string[]}
 */
export function extractMacroTags(template) {
  if (typeof template !== 'string') return [];
  const matches = template.match(/\{([a-zA-Z0-9_.-]+)\}/g);
  return matches ? [...new Set(matches)] : [];
}

/**
 * Safely parse raw form data from JSON string, object, or fallback,
 * stripping prototype manipulation keys.
 *
 * @param {unknown} rawFormData
 * @returns {Record<string, unknown>}
 */
export function parseFormData(rawFormData) {
  if (!rawFormData) return {};
  if (typeof rawFormData === 'object' && !Array.isArray(rawFormData)) {
    return rawFormData;
  }
  if (typeof rawFormData === 'string') {
    try {
      const parsed = JSON.parse(rawFormData, (key, value) => {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
          return undefined;
        }
        return value;
      });
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * Safely extract a form field's string value, supporting both structured
 * `{ label, value }` objects and plain scalar values.
 * Strictly prevents prototype method leakage and rejects executable functions.
 *
 * @param {Record<string, unknown>} formDataObj
 * @param {string} fieldId
 * @returns {string}
 */
export function getFormFieldValue(formDataObj, fieldId) {
  if (
    !formDataObj ||
    typeof formDataObj !== 'object' ||
    Array.isArray(formDataObj) ||
    typeof fieldId !== 'string' ||
    !fieldId
  ) {
    return '';
  }

  const lowerFieldId = fieldId.toLowerCase();
  if (
    lowerFieldId === '__proto__' ||
    lowerFieldId === 'constructor' ||
    lowerFieldId === 'prototype'
  ) {
    return '';
  }

  const hasOwn = (obj, prop) => Object.prototype.hasOwnProperty.call(obj, prop);

  let entry;
  if (hasOwn(formDataObj, fieldId)) {
    entry = formDataObj[fieldId];
  } else {
    const foundKey = Object.keys(formDataObj).find((k) => k.toLowerCase() === lowerFieldId);
    if (foundKey && hasOwn(formDataObj, foundKey)) {
      entry = formDataObj[foundKey];
    }
  }

  if (entry === undefined || entry === null) return '';

  if (typeof entry === 'function' || typeof entry === 'symbol') {
    return '';
  }

  // Structured { label, value } object
  if (typeof entry === 'object' && !Array.isArray(entry)) {
    if (entry.value !== undefined && entry.value !== null) {
      if (typeof entry.value === 'function' || typeof entry.value === 'symbol') {
        return '';
      }
      if (typeof entry.value === 'object') {
        if (Array.isArray(entry.value)) {
          return entry.value
            .map((v) => (v === null || v === undefined ? '' : String(v)))
            .join(', ');
        }
        return '';
      }
      try {
        return String(entry.value);
      } catch {
        return '';
      }
    }
    return '';
  }

  // Array
  if (Array.isArray(entry)) {
    return entry
      .map((v) => (v === null || v === undefined ? '' : String(v)))
      .join(', ');
  }

  // Scalar primitive
  try {
    return String(entry);
  } catch {
    return '';
  }
}

/**
 * Safely parse and format a date value for macro interpolation across platforms.
 *
 * @param {unknown} rawDate Date object, ISO string, or numeric epoch timestamp
 * @param {'discord'|'web'|'plain'} [platform='plain']
 * @returns {string} Formatted date string, or empty string if invalid
 */
export function safeFormatDate(rawDate, platform = 'plain') {
  if (rawDate === null || rawDate === undefined || rawDate === '') return '';
  if (typeof rawDate === 'boolean' || typeof rawDate === 'symbol' || typeof rawDate === 'function') return '';
  if (Array.isArray(rawDate)) return '';

  let d = null;
  if (rawDate instanceof Date) {
    d = rawDate;
  } else if (typeof rawDate === 'number') {
    if (!Number.isFinite(rawDate)) return '';
    d = new Date(rawDate);
  } else if (typeof rawDate === 'string') {
    const trimmed = rawDate.trim();
    if (!trimmed) return '';
    if (/^\d{10,13}$/.test(trimmed)) {
      const num = Number(trimmed);
      d = new Date(trimmed.length === 10 ? num * 1000 : num);
    } else {
      d = new Date(trimmed);
    }
  } else {
    return '';
  }

  if (!d || Number.isNaN(d.getTime())) return '';

  if (platform === 'discord') {
    return `<t:${Math.floor(d.getTime() / 1000)}:f>`;
  }
  if (platform === 'web') {
    return d.toLocaleString('vi-VN');
  }
  return d.toISOString();
}

/**
 * Interpolate macros into a template string in a single pass.
 *
 * @param {string} templateText Template string containing macro tags
 * @param {object} [context={}] Ticket & actor execution context
 * @param {object} [options={}]
 * @param {'discord'|'web'|'plain'} [options.platform='plain'] Output platform formatting
 * @param {boolean} [options.cleanMentions=true] Whether to neutralize @everyone and @here
 * @returns {string}
 */
export function interpolateMacro(templateText, context = {}, options = {}) {
  if (typeof templateText !== 'string' || !templateText) return '';

  const opts = (options && typeof options === 'object') ? options : {};
  const ctx = (context && typeof context === 'object') ? context : {};

  const platform = typeof opts.platform === 'string' ? opts.platform : 'plain';
  const shouldCleanMentions = opts.cleanMentions !== false;

  const ticket = (ctx.ticket && typeof ctx.ticket === 'object') ? ctx.ticket : {};
  const staff = (ctx.staff && typeof ctx.staff === 'object') ? ctx.staff : {};

  const creatorId = ticket.creatorId || ctx.creatorId || ctx.user?.id || '';
  const creatorName = ticket.creatorName || ctx.creatorName || ctx.user?.name || ctx.user?.username || '';
  const staffId = staff.id || ctx.staffId || ticket.claimerId || '';
  const staffName = staff.name || staff.username || staff.displayName || ctx.staffName || ticket.claimerName || '';

  const rawTicketNum = ticket.ticketNum !== undefined ? ticket.ticketNum : ctx.ticketNum;
  const ticketNum = rawTicketNum !== undefined && rawTicketNum !== null && rawTicketNum !== ''
    ? String(rawTicketNum).padStart(4, '0')
    : '';

  const cluster = ticket.cluster?.name || ticket.clusterName || ctx.cluster?.name || ctx.clusterName || (typeof ctx.cluster === 'string' ? ctx.cluster : '') || '';
  const option = ticket.option?.name || ticket.optionName || ctx.option?.name || ctx.optionName || (typeof ctx.option === 'string' ? ctx.option : '') || '';
  const priority = ticket.priority || ctx.priority || '';
  const status = ticket.status || ctx.status || '';
  const channelId = ticket.channelId || ctx.channelId || '';

  // Resolve server IP
  let serverIp = '';
  if (typeof ctx.serverIp === 'string') {
    serverIp = ctx.serverIp;
  } else if (ctx.serverIp && typeof ctx.serverIp === 'object') {
    serverIp = ctx.serverIp.replyText || ctx.serverIp.ip || ctx.serverIp.host || '';
  } else if (ctx.guildConfig?.serverIp) {
    const cfgIp = ctx.guildConfig.serverIp;
    if (typeof cfgIp === 'string') {
      serverIp = cfgIp;
    } else if (cfgIp && typeof cfgIp === 'object') {
      serverIp = cfgIp.replyText || cfgIp.ip || cfgIp.host || '';
    }
  }

  // Resolve createdAt formatted according to platform
  const rawCreatedAt = (ticket.createdAt !== undefined && ticket.createdAt !== null)
    ? ticket.createdAt
    : ctx.createdAt;
  const createdAtFormatted = safeFormatDate(rawCreatedAt, platform);

  // Format {user} according to platform
  let userFormatted = '';
  if (platform === 'discord') {
    userFormatted = creatorId ? `<@${creatorId}>` : (creatorName ? `@${creatorName}` : 'user');
  } else if (platform === 'web') {
    userFormatted = creatorName ? `@${creatorName}` : (creatorId ? `@${creatorId}` : '@user');
  } else {
    userFormatted = creatorName || creatorId || 'user';
  }

  // Format {staff} according to platform
  let staffFormatted = '';
  if (platform === 'discord') {
    staffFormatted = staffId ? `<@${staffId}>` : (staffName || 'Staff');
  } else if (platform === 'web') {
    staffFormatted = staffName ? `@${staffName}` : (staffId ? `@${staffId}` : 'Staff');
  } else {
    staffFormatted = staffName || staffId || 'Staff';
  }

  // Format {channel} according to platform
  let channelFormatted = '';
  if (platform === 'discord') {
    channelFormatted = channelId ? `<#${channelId}>` : '';
  } else {
    channelFormatted = channelId ? String(channelId) : '';
  }

  const formData = parseFormData(ticket.formData || ctx.formData);

  const variables = {
    user: userFormatted,
    'user.id': creatorId,
    'user.name': creatorName,
    staff: staffFormatted,
    'staff.id': staffId,
    'staff.name': staffName,
    ticketnum: ticketNum,
    cluster,
    option,
    priority,
    serverip: serverIp,
    createdat: createdAtFormatted,
    channel: channelFormatted,
    status,
  };

  // Single-pass replacement to prevent recursive macro injection
  const result = templateText.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, tag) => {
    const lowerTag = tag.toLowerCase();

    // Check dynamic form field: {form.<fieldId>}
    if (lowerTag.startsWith('form.')) {
      const fieldId = tag.slice(5);
      return getFormFieldValue(formData, fieldId);
    }

    // Check standard known variables
    if (Object.prototype.hasOwnProperty.call(variables, lowerTag)) {
      return variables[lowerTag];
    }

    // Preserve unrecognized tags
    return match;
  });

  return shouldCleanMentions ? cleanMentions(result) : result;
}
