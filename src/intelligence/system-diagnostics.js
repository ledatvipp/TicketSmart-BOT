import { prisma } from '../lib/db.js';
import { hasPermission, mergeWhereWithTicketScope } from '../api/security/policyCore.js';
import { redactLearningText } from '../smartlearn/resolvedTicketLearning.js';

function requireDiagnosticAccess(user) {
  if (!user || !hasPermission(user, 'ticket.view') || !hasPermission(user, 'ticket.viewInternal')) {
    const error = new Error('Cần quyền xem ticket và nội dung nội bộ để chẩn đoán');
    error.code = 'FORBIDDEN';
    error.statusCode = 403;
    throw error;
  }
}

const clean = (value, max = 400) => redactLearningText(value, max);
const latest = (field) => [{ [field]: 'desc' }, { id: 'desc' }];

export async function performSystemAudit({ user, db = prisma } = {}) {
  requireDiagnosticAccess(user);
  const now = new Date();
  const scoped = (where = {}) => mergeWhereWithTicketScope(where, user);
  const activeWhere = scoped({ status: { in: ['open', 'claimed'] } });
  const unclaimedWhere = scoped({ status: 'open', claimerId: null });
  const lowRatingWhere = { score: { lte: 3 }, ticket: { is: scoped() } };
  const [totalTickets, openTickets, claimedTickets, closedTickets, totalMessages,
    unclaimedCount, unclaimedTickets, slaBreachedTickets, lowRatingsCount, lowRatings,
    recentTickets, openUserGroups, optionDistribution] = await Promise.all([
    db.ticket.count({ where: scoped() }),
    db.ticket.count({ where: scoped({ status: 'open' }) }),
    db.ticket.count({ where: scoped({ status: 'claimed' }) }),
    db.ticket.count({ where: scoped({ status: 'closed' }) }),
    db.message.count({ where: { ticket: { is: scoped() } } }),
    db.ticket.count({ where: unclaimedWhere }),
    db.ticket.findMany({ where: unclaimedWhere, orderBy: [{ openedAt: 'asc' }, { id: 'asc' }], take: 20,
      select: { ticketNum: true, creatorName: true, creatorId: true, type: true, priority: true, openedAt: true, slaBreachedAt: true, option: { select: { name: true } } } }),
    db.ticket.count({ where: scoped({ status: { in: ['open', 'claimed'] }, slaBreachedAt: { not: null } }) }),
    db.rating.count({ where: lowRatingWhere }),
    db.rating.findMany({ where: lowRatingWhere, orderBy: latest('createdAt'), take: 10,
      select: { score: true, comment: true, staffName: true, createdAt: true, ticket: { select: { ticketNum: true } } } }),
    db.ticket.findMany({ where: scoped(), orderBy: latest('openedAt'), take: 5,
      select: { ticketNum: true, creatorName: true, status: true, openedAt: true, type: true, option: { select: { name: true } } } }),
    db.ticket.groupBy({ by: ['creatorId', 'creatorName'], where: activeWhere, _count: { id: true },
      having: { id: { _count: { gt: 1 } } }, orderBy: { _count: { id: 'desc' } }, take: 10 }),
    db.ticket.groupBy({ by: ['type'], where: activeWhere, _count: { id: true }, orderBy: { _count: { id: 'desc' } } }),
  ]);

  const multipleActiveUsers = openUserGroups.map((row) => ({ userId: row.creatorId, username: clean(row.creatorName), openCount: row._count.id }));
  const activeTickets = openTickets + claimedTickets;
  const issues = [];
  const recommendations = [];
  let healthScore = 100;
  if (activeTickets && unclaimedCount / activeTickets > 0.5) {
    healthScore -= 30;
    issues.push({ severity: 'CRITICAL', code: 'UNCLAIMED_BACKLOG', title: 'Ticket chưa có người tiếp nhận',
      detail: `${unclaimedCount}/${activeTickets} ticket đang hoạt động chưa được nhận (${Math.round(unclaimedCount / activeTickets * 100)}%).` });
    recommendations.push('Xem các ticket chờ lâu và phân công nhân sự có quyền phù hợp.');
  }
  if (activeTickets && slaBreachedTickets) {
    healthScore -= Math.min(35, Math.round(slaBreachedTickets / activeTickets * 40));
    issues.push({ severity: 'CRITICAL', code: 'SLA_BREACH', title: 'Ticket có mốc quá hạn SLA',
      detail: `${slaBreachedTickets}/${activeTickets} ticket đang hoạt động có slaBreachedAt.` });
    recommendations.push('Kiểm tra diễn biến phản hồi và mục tiêu SLA trước khi chọn cách xử lý.');
  }
  if (multipleActiveUsers.length) {
    issues.push({ severity: 'INFO', code: 'MULTIPLE_ACTIVE_TICKETS', title: 'Người dùng có nhiều ticket đang hoạt động',
      detail: 'Danh sách giới hạn 10 nhóm; số lượng ticket đồng thời không chứng minh nội dung trùng lặp hoặc spam.' });
  }
  if (lowRatingsCount) {
    healthScore -= 10;
    issues.push({ severity: 'WARNING', code: 'LOW_RATINGS_DETECTED', title: 'Có đánh giá 1–3 sao',
      detail: `${lowRatingsCount} đánh giá trong phạm vi được phép; hiển thị tối đa 10 đánh giá gần nhất. Nội dung cần được kiểm tra trước khi kết luận nguyên nhân.` });
    recommendations.push('Đọc phản hồi và lịch sử xử lý liên quan trước khi kết luận về chất lượng phục vụ.');
  }
  healthScore = Math.max(0, Math.min(100, healthScore));
  return {
    timestamp: now.toISOString(), healthScore, healthScoreKind: 'heuristic',
    healthStatus: healthScore >= 80 ? 'TỐT' : healthScore >= 50 ? 'CẢNH BÁO' : 'NGUY CẤP',
    stats: { totalTickets, openTickets, claimedTickets, closedTickets, totalMessages, activeTickets, slaBreachedTickets, unclaimedCount, lowRatingsCount },
    issues, recommendations, multipleActiveUsers,
    // Compatibility key; these rows are concurrent tickets, not spam findings.
    duplicateSpammers: multipleActiveUsers,
    optionDistribution: optionDistribution.map((row) => ({ type: clean(row.type), count: row._count.id })),
    criticalTickets: unclaimedTickets.slice(0, 10).map((row) => ({ ticketNum: row.ticketNum, type: clean(row.option?.name || row.type),
      creator: clean(row.creatorName), creatorId: row.creatorId, priority: clean(row.priority),
      daysOld: (Math.max(0, now - new Date(row.openedAt)) / 86400000).toFixed(1), isSlaBreached: Boolean(row.slaBreachedAt) })),
    lowRatings: lowRatings.map((row) => ({ score: row.score, staffName: clean(row.staffName || 'Hệ thống'), comment: clean(row.comment || 'Không để lại lời nhắn', 1800), ticketNum: row.ticket?.ticketNum ?? null, createdAt: row.createdAt })),
    recentTickets: recentTickets.map((row) => ({ ticketNum: row.ticketNum, creator: clean(row.creatorName), status: clean(row.status), type: clean(row.option?.name || row.type || 'Khác'), openedAt: row.openedAt })),
  };
}

export async function diagnoseSingleTicket(ticketNum, { user, db = prisma } = {}) {
  requireDiagnosticAccess(user);
  const num = Number(ticketNum);
  if (!Number.isSafeInteger(num) || num <= 0) {
    const error = new Error('Số ticket không hợp lệ');
    error.statusCode = 400;
    throw error;
  }
  const scoped = (where = {}) => mergeWhereWithTicketScope(where, user);
  const ticket = await db.ticket.findFirst({ where: scoped({ ticketNum: num }), select: {
    id: true, ticketNum: true, type: true, clusterKey: true, status: true, priority: true, creatorName: true, creatorId: true,
    claimerName: true, openedAt: true, closedAt: true, slaBreachedAt: true, option: { select: { name: true } },
    rating: { select: { score: true, comment: true } },
    messages: { orderBy: latest('timestamp'), take: 30, select: { id: true, authorName: true, authorId: true, content: true, timestamp: true, isBot: true, isInternal: true } },
  } });
  if (!ticket) return null;
  const historyWhere = scoped({ creatorId: ticket.creatorId, id: { not: ticket.id } });
  const [playerHistory, otherTicketsCount, messagesCount] = await Promise.all([
    db.ticket.findMany({ where: historyWhere, orderBy: latest('openedAt'), take: 5, select: { ticketNum: true, status: true, type: true, openedAt: true, closedAt: true } }),
    db.ticket.count({ where: historyWhere }),
    db.message.count({ where: { ticketId: ticket.id, ticket: { is: scoped() } } }),
  ]);
  // Fetch newest first, then restore chronological display including stable ties.
  const messages = [...ticket.messages].reverse().map((row) => ({ ...row, authorName: clean(row.authorName), content: clean(row.content, 1800) }));
  const creatorText = messages.filter((row) => row.authorId === ticket.creatorId && !row.isBot && !row.isInternal).map((row) => row.content).join(' ');
  let issueCategory = 'Yêu cầu hỗ trợ chung';
  let suggestedAction = 'Đọc nội dung và hỏi thêm thông tin cần thiết trước khi kết luận.';
  if (/nạp|chuyển khoản|bank|momo|card|thẻ|tiền|atm/i.test(creatorText)) {
    issueCategory = 'Có đề cập giao dịch (chưa xác minh)';
    suggestedAction = 'Yêu cầu mã giao dịch và thông tin cần thiết qua ticket riêng; đối chiếu nguồn thanh toán trước khi quyết định xử lý.';
  } else if (/hack|lừa đảo|scam|mất đồ|mất acc|bị cướp/i.test(creatorText)) {
    issueCategory = 'Có đề cập bảo mật hoặc tranh chấp (chưa xác minh)';
    suggestedAction = 'Thu thập thời điểm, cụm máy chủ và bằng chứng; đối chiếu nhật ký có sẵn trước khi kết luận.';
  } else if (/lỗi|bug|kẹt|lag|crash/i.test(creatorText)) {
    issueCategory = 'Có đề cập lỗi kỹ thuật (chưa xác minh)';
    suggestedAction = 'Hỏi thời điểm, phiên bản, cụm máy chủ và cách tái hiện; xác minh lỗi trước khi chọn biện pháp xử lý.';
  }
  return {
    ticketNum: ticket.ticketNum, id: ticket.id, type: clean(ticket.option?.name || ticket.type), clusterKey: clean(ticket.clusterKey || 'Chung'),
    status: clean(ticket.status), priority: clean(ticket.priority), creatorName: clean(ticket.creatorName), creatorId: ticket.creatorId,
    claimerName: clean(ticket.claimerName || 'Chưa nhận'), openedAt: ticket.openedAt, closedAt: ticket.closedAt, slaBreached: Boolean(ticket.slaBreachedAt),
    detectedUrgency: 'Chưa xác minh; tham khảo priority và SLA đã lưu', issueCategory, suggestedAction, suggestedCommands: [],
    draftResponse: `Chào bạn, để xem xét ticket #${ticket.ticketNum}, bạn vui lòng bổ sung thời điểm, cụm máy chủ và bằng chứng liên quan. Không gửi mật khẩu, OTP hoặc token. Kết quả xử lý cần được xác minh trước khi thông báo.`,
    messagesCount, messages, contextMessagesCount: messages.length,
    playerHistory: { otherTicketsCount, recentTickets: playerHistory.map((row) => ({ ...row, type: clean(row.type), status: clean(row.status) })) },
    rating: ticket.rating ? { score: ticket.rating.score, comment: clean(ticket.rating.comment, 1800) } : null,
  };
}
