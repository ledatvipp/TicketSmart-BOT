import { prisma } from '../../lib/db.js';
import { findAccessibleTicket, ticketScopeForUser } from '../security/policy.js';
import {
  cleanDate,
  cleanEnum,
  cleanId,
  cleanInteger,
  cleanString,
  ValidationError,
} from '../security/validation.js';

function safeParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

/**
 * GET /api/audit
 * Multi-criteria filterable audit log query.
 */
export async function getAuditLog(req, res, next) {
  try {
    const ticketId = req.query.ticketId ? cleanId(req.query.ticketId, 'Ticket ID') : null;
    const actorId = req.query.actorId ? cleanString(req.query.actorId, { min: 1, max: 64, allowEmpty: false }) : null;
    const actorKind = req.query.actorKind && req.query.actorKind !== 'ALL'
      ? cleanEnum(req.query.actorKind, ['user', 'bot', 'system', 'ai'], 'Loại tác tử')
      : null;
    const category = req.query.category && req.query.category !== 'ALL'
      ? cleanString(req.query.category, { min: 1, max: 50, allowEmpty: false })
      : null;
    const action = req.query.action && req.query.action !== 'ALL'
      ? cleanString(req.query.action, { min: 1, max: 100, allowEmpty: false })
      : null;

    // Date range filtering (supports ISO strings or YYYY-MM-DD dates)
    const rawFrom = req.query.startDate || req.query.from;
    const rawTo = req.query.endDate || req.query.to;
    const startDate = rawFrom ? cleanDate(rawFrom, 'Từ ngày') : null;
    let endDate = rawTo ? cleanDate(rawTo, 'Đến ngày') : null;
    if (endDate && typeof rawTo === 'string' && rawTo.trim().length === 10) {
      // Extend YYYY-MM-DD to end of the day 23:59:59.999Z
      endDate = new Date(endDate.getTime() + 86400_000 - 1);
    }

    const rawSearch = req.query.search || req.query.q;
    const search = rawSearch ? cleanString(rawSearch, { min: 1, max: 100, allowEmpty: false }) : null;

    // Pagination
    const limit = cleanInteger(req.query.limit, { min: 1, max: 200, fallback: 50 });
    const rawPage = req.query.page;
    const rawOffset = req.query.offset;
    let page = rawPage !== undefined ? cleanInteger(rawPage, { min: 1, max: 10_000, fallback: 1 }) : null;
    let offset = rawOffset !== undefined ? cleanInteger(rawOffset, { min: 0, max: 1_000_000, fallback: 0 }) : null;

    if (page !== null) {
      offset = (page - 1) * limit;
    } else if (offset !== null) {
      page = Math.floor(offset / limit) + 1;
    } else {
      page = 1;
      offset = 0;
    }

    if (ticketId && !(await findAccessibleTicket({ id: ticketId, user: req.user }))) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy ticket' });
    }

    const conditions = [];
    if (ticketId) conditions.push({ ticketId });
    if (actorId) conditions.push({ actorId });
    if (actorKind) conditions.push({ actorKind });

    if (action) {
      conditions.push({ action });
    } else if (category) {
      conditions.push({ action: { startsWith: `${category}.` } });
    }

    if (startDate || endDate) {
      const dateFilter = {};
      if (startDate) dateFilter.gte = startDate;
      if (endDate) dateFilter.lte = endDate;
      conditions.push({ createdAt: dateFilter });
    }

    if (search) {
      conditions.push({
        OR: [
          { actorName: { contains: search } },
          { actorId: { contains: search } },
          { action: { contains: search } },
          { metadata: { contains: search } },
        ],
      });
    }

    const ticketScope = ticketScopeForUser(req.user);
    if (Object.keys(ticketScope).length) {
      conditions.push({ ticket: ticketScope });
    }

    const where = conditions.length > 0 ? { AND: conditions } : {};

    const [total, items] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
    ]);

    const totalPages = Math.ceil(total / limit) || 1;

    res.json({
      success: true,
      data: {
        total,
        page,
        limit,
        totalPages,
        items: items.map((item) => ({ ...item, metadata: safeParse(item.metadata) })),
      },
      pagination: {
        total,
        page,
        limit,
        totalPages,
      },
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(400).json({ success: false, message: error.message });
    }
    next(error);
  }
}

/**
 * GET /api/audit/:id
 * Retrieve a single audit log entry by ID for the Inspector.
 */
export async function getAuditLogById(req, res, next) {
  try {
    const id = cleanId(req.params.id, 'Audit Log ID');
    const entry = await prisma.auditLog.findUnique({
      where: { id },
      include: {
        ticket: {
          select: {
            id: true,
            ticketNum: true,
            type: true,
            status: true,
            priority: true,
            creatorName: true,
            optionId: true,
          },
        },
      },
    });

    if (!entry) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy bản ghi kiểm toán' });
    }

    if (entry.ticketId) {
      const accessible = await findAccessibleTicket({ id: entry.ticketId, user: req.user });
      if (!accessible) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy bản ghi kiểm toán' });
      }
    }

    res.json({
      success: true,
      data: {
        ...entry,
        metadata: safeParse(entry.metadata),
      },
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(400).json({ success: false, message: error.message });
    }
    next(error);
  }
}
