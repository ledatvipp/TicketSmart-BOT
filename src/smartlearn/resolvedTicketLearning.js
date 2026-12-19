import { createOrMergeCandidate } from './smartLearnService.js';
import { currentReviewerAccess, discordRead } from './review-access.js';
import { hasPermission } from '../api/security/policyCore.js';
import { scrubSecretsAndPII, checkCompleteness, isCasualOrBanterAnswer, isCasualOrBanterQuestion } from './smartLearnQualityGate.js';

function clean(value, max = 4000) {
  return String(value ?? '')
    .replace(/@everyone|@here/gi, '@ everyone')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, max);
}

function redactJsonCredentials(value) {
  let text = String(value ?? '');
  // Consume the complete JSON value, including nested objects and escaped strings,
  // before truncation; masking only its first word leaks the remainder.
  const key = /"(?:password|pass|mat\s*khau|mật\s*khẩu|otp|2fa|token|secret|api[_ -]?key|apiKey|access[_-]?token|refresh[_-]?token|authorization)"\s*:\s*/gi;
  let match;
  let cursor = 0;
  let result = '';
  while ((match = key.exec(text))) {
    const start = key.lastIndex;
    let end = start;
    let quoted = false;
    let escaped = false;
    let depth = 0;
    for (; end < text.length; end++) {
      const char = text[end];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') { quoted = false; if (!depth) { end++; break; } }
      } else if (char === '"') quoted = true;
      else if (char === '{' || char === '[') depth++;
      else if (char === '}' || char === ']') { if (!depth) break; if (--depth === 0) { end++; break; } }
      else if (!depth && (char === ',' || /\s/.test(char))) break;
    }
    result += text.slice(cursor, start) + '"[REDACTED]"';
    cursor = end;
    key.lastIndex = end;
  }
  result += text.slice(cursor);
  // JSON encoded inside a string is parsed separately so escaped key names are
  // redacted as well. Ignore non-JSON strings without changing their meaning.
  return result.replace(/"(?:\\.|[^"\\])*"/g, raw => {
    try {
      const content = JSON.parse(raw);
      if (!/[{[]/.test(content) || !/password|token|secret|api.?key|otp|authorization/i.test(content)) return raw;
      const masked = redactJsonCredentials(content);
      return masked === content ? raw : JSON.stringify(masked);
    } catch { return raw; }
  });
}

export function redactLearningText(value, max = 4000) {
  return scrubSecretsAndPII(value, max);
}

function meaningfulStaffAnswer(value) {
  const text = redactLearningText(value, 4000);
  if (text.length < 8) return false;
  if (isCasualOrBanterAnswer(text)) return false;
  const compact = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return !['ok', 'oke', 'okay', 'done', 'xong', 'da xong', 'đã xong', 'da xu ly', 'đã xử lý', 'fixed'].includes(compact);
}

export function extractResolvedTicketKnowledge(ticket, messages = [], { staffIds = [] } = {}) {
  if (!ticket || ticket.status !== 'closed') return null;
  const staff = new Set((staffIds || []).filter(Boolean));

  const publicMessages = (messages || [])
    .filter((row) => row && !row.isInternal)
    .sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0));
  const userMessages = publicMessages.filter((row) => row.authorId === ticket.creatorId && !row.isBot && clean(row.content, 2000).length >= 3);
  const staffMessages = publicMessages.filter((row) => !row.isBot && staff.has(row.authorId) && new Date(row.timestamp || 0) > new Date(userMessages[0]?.timestamp || 0) && meaningfulStaffAnswer(row.content));
  if (!userMessages.length || !staffMessages.length) return null;

  const firstQuestion = redactLearningText(userMessages[0].content, 1000);
  const latestQuestion = userMessages.length > 1 ? redactLearningText(userMessages.at(-1).content, 800) : '';
  const question = [firstQuestion, latestQuestion && latestQuestion !== firstQuestion ? `Bổ sung: ${latestQuestion}` : '']
    .filter(Boolean).join('\n').slice(0, 1500);

  const answerRows = staffMessages.slice(-3).map((row) => redactLearningText(row.content, 1800)).filter(Boolean);
  const answer = [...new Set(answerRows)].join('\n\n').slice(0, 5000);
  if (question.length < 3 || answer.length < 16) return null;
  if (isCasualOrBanterQuestion(question) || isCasualOrBanterAnswer(answer)) return null;

  const completeness = checkCompleteness(question, answer, { formFields: ticket.formData });
  if (!completeness.isComplete) return null;

  return {
    clusterKey: ticket.clusterKey || null,
    intentKey: ticket.aiLastIntent || null,
    question,
    proposedTitle: `${ticket.type || 'Ticket'} • ${question.replace(/\s+/g, ' ').slice(0, 110)}`,
    proposedAnswer: answer,
    sourceType: 'TICKET_RESOLUTION',
    sourceTicketId: ticket.id,
    sourceChannelId: ticket.channelId || null,
    sourceUserId: ticket.creatorId || null,
    sourceUserName: ticket.creatorName || null,
    sourceExamples: [{ question, proposedAnswer: answer, sourceType: 'TICKET_RESOLUTION', visibility: 'PRIVATE', redacted: true, requiresPublicationConfirmation: true, sourceTicketId: ticket.id, sourceChannelId: ticket.channelId || null, sourceUserId: ticket.creatorId, sourceMessageId: userMessages[0].discordMessageId || null, sourceMessageIds: [...userMessages, ...staffMessages].map(row => row.discordMessageId).filter(Boolean), answerAuthorIds: staffMessages.map(row => row.authorId), provenance: [...userMessages, ...staffMessages].map(row => ({ recordId: row.id, messageId: row.discordMessageId || null, authorId: row.authorId, channelId: ticket.channelId || null, visibility: 'PRIVATE', isHelper: staff.has(row.authorId) })) }],
    sourceConfidence: 0.95,
    evidenceScore: 0.92,
    negativeSignal: false,
  };
}

export async function captureResolvedTicketLearning(prisma, ticketId, {
  guildId = process.env.GUILD_ID, read = discordRead, access = currentReviewerAccess,
} = {}) {
  if (!prisma || !ticketId || !guildId) return { skipped: true, reason: 'missing_context' };
  const config = await prisma.guildConfig.findUnique({ where: { guildId } });
  if (!config?.smartLearnEnabled || config.smartLearnFromResolvedTickets === false) {
    return { skipped: true, reason: 'disabled' };
  }

  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    include: { messages: { where: { isInternal: false }, orderBy: { timestamp: 'desc' }, take: 50 } },
  });
  if (!ticket || ticket.status !== 'closed') return { skipped: true, reason: 'ticket_not_closed' };

  const possibleStaffIds = [...new Set(ticket.messages.filter((row) => !row.isBot && row.authorId !== ticket.creatorId).map((row) => row.authorId))];
  const staffRows = possibleStaffIds.length
    ? await prisma.staff.findMany({ where: { discordId: { in: possibleStaffIds }, role: { not: 'VIEWER' } } })
    : [];
  const sourceCandidate = {
    guildId, clusterKey: ticket.clusterKey, sourceType: 'TICKET_RESOLUTION',
    sourceTicketId: ticket.id, sourceChannelId: ticket.channelId,
    sourceExamples: [{ sourceTicketId: ticket.id, sourceChannelId: ticket.channelId,
      provenance: ticket.messages.map(row => ({ recordId: row.id, messageId: row.discordMessageId || null, channelId: ticket.channelId })) }],
  };
  // Reuse the same current Discord snapshot for all helper checks in this job.
  // Bound source verification so a broken Discord API cannot hold a lease indefinitely.
  const verifyStaff = async (rows) => {
    const deadline = Date.now() + 45000;
    const snapshot = new Map();
    const cachedRead = async (path) => {
      if (Date.now() > deadline) throw new Error('extraction_unavailable');
      if (!snapshot.has(path)) snapshot.set(path, read(path));
      const result = await snapshot.get(path);
      if (Date.now() > deadline) throw new Error('extraction_unavailable');
      return result;
    };
    const verifiedIds = [];
    for (const row of rows) {
      if (!hasPermission(row, 'ticket.reply')) continue;
      const verified = await access(prisma, sourceCandidate, row.discordId, { read: cachedRead, purpose: 'read' });
      if (verified.allowed) verifiedIds.push(row.discordId);
    }
    return verifiedIds;
  };
  const staffIds = await verifyStaff(staffRows);

  const extracted = extractResolvedTicketKnowledge(ticket, ticket.messages, { staffIds });
  if (!extracted) return { skipped: true, reason: 'no_verified_resolution' };
  // Recheck current author permissions and configuration before persistence.
  const answerIds = [...new Set(extracted.sourceExamples.flatMap(example => example.answerAuthorIds || []))];
  const currentStaff = await prisma.staff.findMany({ where: { discordId: { in: answerIds }, role: { not: 'VIEWER' } } });
  const currentIds = new Set(await verifyStaff(currentStaff));
  const currentConfig = await prisma.guildConfig.findUnique({ where: { guildId } });
  if (!currentConfig?.smartLearnEnabled || currentConfig.smartLearnFromResolvedTickets === false) return { skipped: true, reason: 'disabled' };
  if (!extracted.sourceExamples.every(example => (example.answerAuthorIds || []).length && example.answerAuthorIds.every(id => currentIds.has(id)))) return { skipped: true, reason: 'no_verified_resolution' };
  const currentTicket = await prisma.ticket.findUnique({ where: { id: ticketId } });
  if (!currentTicket || currentTicket.status !== 'closed') return { skipped: true, reason: 'ticket_not_closed' };
  return createOrMergeCandidate(prisma, { guildId, ...extracted });
}
