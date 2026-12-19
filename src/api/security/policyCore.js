export const STAFF_ROLES = Object.freeze(['VIEWER', 'MOD', 'SENIOR', 'ADMIN']);

/**
 * Internal storage sentinel for an explicit "no option access" scope.
 * Legacy empty-string rows still mean "all options" so existing installations
 * keep their access after upgrading.
 */
export const NO_OPTIONS_SENTINEL = '!none';

export const KNOWN_PERMISSIONS = Object.freeze([
  'ticket.view',
  'ticket.reply',
  'ticket.claim',
  'ticket.assign',
  'ticket.move',
  'ticket.close',
  'ticket.note',
  'ticket.viewInternal',
  'ticket.priority',
  'ticket.tags',
  'ticket.watch',
  'ticket.export',
  'ticket.exportInternal',
  'ticket.bulk',
  'ticket.sendToChannel',
  'ticket.workflow',
  'analytics.view',
  'analytics.export',
  'audit.view',
  'knowledge.view',
  'knowledge.manage',
  'canned.view',
  'canned.manage',
  'faq.view',
  'faq.manage',
  'intelligence.view',
  'intelligence.review',
  'moderation.view',
  'moderation.manage',
  'smartlearn.view',
  'smartlearn.review',
  'config.manage',
  'staff.manage',
  'cluster.manage',
  'banner.manage',
  'webhook.manage',
]);

const KNOWN_PERMISSION_SET = new Set(KNOWN_PERMISSIONS);

const ROLE_PERMISSIONS = Object.freeze({
  VIEWER: new Set([
    'ticket.view',
    'knowledge.view',
  ]),
  MOD: new Set([
    'moderation.view',
    'ticket.view',
    'ticket.reply',
    'ticket.claim',
    'ticket.move',
    'ticket.close',
    'ticket.note',
    'ticket.viewInternal',
    'ticket.priority',
    'ticket.tags',
    'ticket.watch',
    'ticket.export',
    'analytics.view',
    'audit.view',
    'knowledge.view',
    'canned.view',
    'faq.view',
    'intelligence.view',
    'smartlearn.view',
  ]),
  SENIOR: new Set([
    'moderation.view',
    'moderation.manage',
    'ticket.view',
    'ticket.reply',
    'ticket.claim',
    'ticket.assign',
    'ticket.move',
    'ticket.close',
    'ticket.note',
    'ticket.priority',
    'ticket.tags',
    'ticket.watch',
    'ticket.export',
    'ticket.exportInternal',
    'ticket.viewInternal',
    'ticket.bulk',
    'ticket.sendToChannel',
    'ticket.workflow',
    'analytics.view',
    'analytics.export',
    'audit.view',
    'knowledge.view',
    'canned.view',
    'faq.view',
    'intelligence.view',
    'smartlearn.view',
    'smartlearn.review',
  ]),
  ADMIN: new Set(['*']),
});

// Mapping từ tên permission cũ để không làm hỏng DB đang dùng.
const LEGACY_PERMISSION_ALIASES = Object.freeze({
  canView: 'ticket.view',
  canReply: 'ticket.reply',
  canClaim: 'ticket.claim',
  canMove: 'ticket.move',
  canClose: 'ticket.close',
  canReopen: 'ticket.close',
  canBulk: 'ticket.bulk',
  canExport: 'ticket.export',
  canViewInternal: 'ticket.viewInternal',
  canConfig: 'config.manage',
  canStaff: 'staff.manage',
  canAudit: 'audit.view',
  canAnalytics: 'analytics.view',
});

function parseObject(value) {
  if (!value) return {};
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function normalizeRole(role) {
  const normalized = String(role || 'VIEWER').trim().toUpperCase();
  return STAFF_ROLES.includes(normalized) ? normalized : 'VIEWER';
}

/**
 * Return values:
 *   null -> all options (legacy empty string / "*")
 *   []   -> explicitly no option access
 *   [...] -> explicit option allow-list
 */
export function parseAllowedOptions(value) {
  if (Array.isArray(value)) {
    const normalized = [...new Set(value.map((item) => String(item || '').trim()).filter(Boolean))];
    if (normalized.includes('*')) return null;
    if (normalized.includes(NO_OPTIONS_SENTINEL)) return [];
    return normalized;
  }

  const raw = String(value ?? '').trim();
  if (!raw || raw === '*') return null;
  const normalized = [...new Set(raw.split(',').map((item) => item.trim()).filter(Boolean))];
  if (normalized.includes('*')) return null;
  if (normalized.includes(NO_OPTIONS_SENTINEL)) return [];
  return normalized;
}

/**
 * Persist option scopes without overloading [] as "all". Existing callers that
 * pass a non-empty list remain compatible. Use allOptions=true for global access.
 */
export function serializeAllowedOptions(value, { allOptions = false } = {}) {
  if (allOptions) return '';
  const parsed = parseAllowedOptions(value);
  if (parsed === null) return '';
  return parsed.length === 0 ? NO_OPTIONS_SENTINEL : parsed.join(',');
}

export function normalizePermissionName(permission) {
  const raw = String(permission || '');
  const normalized = LEGACY_PERMISSION_ALIASES[raw] || raw;
  return KNOWN_PERMISSION_SET.has(normalized) ? normalized : null;
}

export function isKnownPermission(permission) {
  return normalizePermissionName(permission) !== null;
}

export function permissionsForStaff(staff) {
  const role = normalizeRole(staff?.role);
  const granted = new Set(ROLE_PERMISSIONS[role] || []);
  const overrides = parseObject(staff?.permissions);

  for (const [rawKey, rawValue] of Object.entries(overrides)) {
    const key = normalizePermissionName(rawKey);
    // Ignore stale/unknown DB keys so a future feature cannot accidentally
    // activate an old typo or pre-created permission.
    if (!key) continue;
    if (rawValue === true) granted.add(key);
    if (rawValue === false) granted.delete(key);
  }

  return granted;
}

export function hasPermission(user, permission) {
  if (!user) return false;
  if (user.authKind === 'bot' || user.role === 'BOT') return true;
  const permissions = permissionsForStaff(user);
  return permissions.has('*') || permissions.has(permission);
}

export function safeStaff(staff) {
  if (!staff) return null;
  const allowedOptions = parseAllowedOptions(staff.allowedOptions);
  return {
    discordId: staff.discordId,
    username: staff.username,
    avatar: staff.avatar || null,
    role: normalizeRole(staff.role),
    permissions: Object.fromEntries([...permissionsForStaff(staff)].filter((p) => p !== '*').map((p) => [p, true])),
    allowedOptions: allowedOptions || [],
    allOptions: allowedOptions === null,
    addedAt: staff.addedAt,
    updatedAt: staff.updatedAt,
  };
}

export function ticketScopeForUser(user) {
  if (!user || user.authKind === 'bot' || hasPermission(user, '*') || user.allOptions === true) return {};
  const allowed = parseAllowedOptions(user.allowedOptions);
  return allowed === null ? {} : { optionId: { in: allowed } };
}

/** Merge scope bằng AND để không phá các filter OR hiện có. */
export function mergeWhereWithTicketScope(where = {}, user) {
  const scope = ticketScopeForUser(user);
  if (Object.keys(scope).length === 0) return where;
  if (!where || Object.keys(where).length === 0) return scope;
  return { AND: [where, scope] };
}

export function canViewInternal(user) {
  return hasPermission(user, 'ticket.viewInternal') || hasPermission(user, 'ticket.exportInternal');
}

export function publicTicketPayload(ticket) {
  if (!ticket || typeof ticket !== 'object') return ticket;
  const { note: _note, aiSummary: _summary, ...visible } = ticket;
  if (visible.ticket && typeof visible.ticket === 'object') visible.ticket = publicTicketPayload(visible.ticket);
  return visible;
}
