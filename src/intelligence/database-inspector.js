import { prisma } from '../lib/db.js';
import { hasPermission, mergeWhereWithTicketScope, permissionsForStaff } from '../api/security/policyCore.js';
import { redactLearningText } from '../smartlearn/resolvedTicketLearning.js';

function projection(fields) {
  return Object.fromEntries(fields.split(' ').map((field) => [field, true]));
}

// Authentication, credentials, delivery payloads and arbitrary JSON are excluded.
const TABLES = Object.freeze({
  Ticket: { model: 'ticket', scoped: true, select: projection('id ticketNum optionId type clusterKey creatorName claimerName status priority openedAt closedAt slaBreachedAt'), orderBy: [{ openedAt: 'desc' }, { id: 'desc' }] },
  Message: { model: 'message', scoped: true, relation: true, select: projection('id ticketId authorName isBot isInternal content timestamp'), orderBy: [{ timestamp: 'desc' }, { id: 'desc' }] },
  Rating: { model: 'rating', scoped: true, relation: true, select: projection('id ticketId score comment staffName createdAt'), orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
  GuildConfig: { model: 'guildConfig', select: projection('guildId aiProvider openRouterModel miniMaxModel slaUrgentMinutes slaNormalMinutes globalMaxOpenPerUser defaultAutoCloseHours defaultAutoEscalateMinutes ticketAiEnabled smartSupportEnabled'), orderBy: { guildId: 'asc' } },
  AuditLog: { model: 'auditLog', select: projection('id action actorKind createdAt'), orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
  Cluster: { model: 'cluster', select: projection('id key name description isActive sortOrder'), orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
  Option: { model: 'option', select: projection('id name description isActive sortOrder clusterKeys maxOpenPerUser autoCloseHours autoEscalateMinutes slaResponseMinutes'), orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
  Faq: { model: 'faq', select: projection('id title content category enabled views'), orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
  CannedResponse: { model: 'cannedResponse', select: projection('id shortcut title content category'), orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
});

function isAdmin(user) {
  return Boolean(user && permissionsForStaff(user).has('*'));
}

function requireAccess(table, user) {
  if (!user || (table.scoped
    ? !hasPermission(user, 'ticket.view') || !hasPermission(user, 'ticket.viewInternal')
    : !isAdmin(user))) {
    const error = new Error('Không có quyền đọc dữ liệu chẩn đoán này');
    error.code = 'FORBIDDEN';
    error.statusCode = 403;
    throw error;
  }
}

function whereFor(table, { user, guildId }) {
  if (table.scoped) {
    const ticket = mergeWhereWithTicketScope({}, user);
    return table.relation ? { ticket: { is: ticket } } : ticket;
  }
  // Ticket data is single-installation data: the schema has no guildId.
  return table.model === 'guildConfig' && guildId ? { guildId } : {};
}

function redactRow(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key,
    typeof value === 'string' && !/^(id|ticketId|optionId|guildId)$/.test(key)
      ? redactLearningText(value, key === 'content' ? 1800 : 400) : value,
  ]));
}

// Compatibility export: filesystem locations are private operational data.
export function getDataDbFilePath() {
  return null;
}

export async function getFullDatabaseOverview({ guildId, user, db = prisma } = {}) {
  requireAccess(TABLES.Ticket, user);
  const visible = Object.entries(TABLES).filter(([, table]) => table.scoped || isAdmin(user));
  const tables = await Promise.all(visible.map(async ([name, table]) => ({
    name, count: await db[table.model].count({ where: whereFor(table, { guildId, user }) }),
  })));
  tables.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  let configSnapshot = null;
  let topActions = [];
  if (isAdmin(user)) {
    if (guildId) configSnapshot = await db.guildConfig.findUnique({ where: { guildId }, select: TABLES.GuildConfig.select });
    const auditStats = await db.auditLog.groupBy({ by: ['action'], _count: { id: true }, orderBy: { _count: { id: 'desc' } }, take: 8 });
    topActions = auditStats.map((row) => ({ action: redactLearningText(row.action, 120), count: row._count.id }));
  }
  return {
    filePath: null, fileExists: null, fileSizeMb: null, fileMetricsAvailable: false,
    totalTables: tables.length, tableCoverage: 'authorized_catalog', tables,
    topTables: tables.slice(0, 10), emptyTablesCount: tables.filter((row) => row.count === 0).length,
    activeTablesCount: tables.filter((row) => row.count > 0).length,
    configSnapshot: configSnapshot && redactRow(configSnapshot), auditSnapshot: { topActions },
  };
}

export async function getTableSampleData(tableName, limit = 5, { guildId, user, db = prisma } = {}) {
  const safeName = String(tableName || '').trim();
  const table = Object.hasOwn(TABLES, safeName) ? TABLES[safeName] : null;
  if (!table) {
    const error = new Error('Bảng không nằm trong danh mục dữ liệu an toàn');
    error.code = 'TABLE_NOT_ALLOWED';
    error.statusCode = 400;
    throw error;
  }
  requireAccess(table, user);
  const boundedLimit = Math.max(1, Math.min(25, Math.floor(Number(limit)) || 5));
  const where = whereFor(table, { guildId, user });
  const [rows, totalRows] = await Promise.all([
    db[table.model].findMany({ where, select: table.select, orderBy: table.orderBy, take: boundedLimit }),
    db[table.model].count({ where }),
  ]);
  return {
    tableName: safeName, totalRows,
    columns: Object.keys(table.select).map((name, cid) => ({ cid, name, type: null, notnull: null, pk: name === 'id' })),
    columnSource: 'safe_projection', sampleRows: rows.map(redactRow),
  };
}
