import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAiChatConfig, normalizeConversationLearningConfig, isSelectedPublicChannel, isSelectedLearningChannel } from '../src/intelligence/support-config.js';
import { validateLearningPairs, extractConversationLearning } from '../src/smartlearn/conversation-learning.js';
import { redactLearningText, extractResolvedTicketKnowledge } from '../src/smartlearn/resolvedTicketLearning.js';
import { conversationHistory } from '../src/intelligence/conversationEngine.js';
import { channelPermissions, currentReviewerAccess, currentCandidateReadAccess, currentTranscriptAccess, requiresPublicConfirmation, candidateSourceChannels } from '../src/smartlearn/review-access.js';
import { createOrMergeCandidate, reviewCandidate, candidateReviewFingerprint } from '../src/smartlearn/smartLearnService.js';
import { selectPublicReplyPurpose, queueAiSupportMessage, stopAiSupportRuntime } from '../src/bot/handlers/ai-support-handler.js';

const channelId = '123456789012345678';
const otherChannelId = '223456789012345678';
const guildId = '323456789012345678';
const reviewerId = '423456789012345678';
const roleId = '523456789012345678';
const question = { id: 'q', channelId, authorId: 'player', content: 'Làm sao dùng lệnh spawn?', timestamp: 1, isHelper: false, visibility: 'PUBLIC' };
const staffAnswer = { id: 'a', channelId, authorId: 'staff', content: 'Bạn dùng /spawn để trở về điểm xuất phát.', timestamp: 2, isHelper: true, replyToMessageId: 'q', visibility: 'PUBLIC' };

test('selected channel gate rejects empty lists, mentions elsewhere, and private channels before content reads', () => {
  const message = { guild: { roles: { everyone: {} } }, author: { bot: false }, channelId, channel: { permissionsFor: () => ({ has: () => true }) } };
  Object.defineProperty(message, 'content', { get: () => { throw new Error('must not read content'); } });
  assert.equal(isSelectedPublicChannel(message, []), false);
  assert.equal(isSelectedPublicChannel(message, [otherChannelId]), false);
  assert.equal(isSelectedPublicChannel(message, [channelId]), true);
  message.channel.type = 12;
  assert.equal(isSelectedPublicChannel(message, [channelId]), false);
  message.channel.type = 0;
  message.channel.permissionsFor = () => ({ has: () => false });
  assert.equal(isSelectedPublicChannel(message, [channelId]), false);
  assert.equal(queueAiSupportMessage(message, { smartSupportEnabled: true, smartSupportChannelIds: '', aiChatConfig: { enabled: true, channelIds: [] } }), false);
});

test('FAQ and chat selected together produce one purpose, support evidence wins and casual mentions stay chat', () => {
  const scope = { supportSelected: true, chatSelected: true, mentioned: true };
  assert.equal(selectPublicReplyPurpose({ ...scope, supportQuestion: true }), 'support');
  assert.equal(selectPublicReplyPurpose({ ...scope, supportQuestion: false, approvedEvidence: true }), 'support');
  assert.equal(selectPublicReplyPurpose({ ...scope, supportQuestion: false }), 'chat');
  assert.equal(selectPublicReplyPurpose({ ...scope, mentioned: false, supportQuestion: false }), null);
  assert.equal(selectPublicReplyPurpose({ ...scope, supportSelected: false, chatSelected: false, supportQuestion: true }), null);
});

test('chat and learning normalize safe disabled defaults and bounded memory', () => {
  assert.deepEqual(normalizeAiChatConfig().channelIds, []);
  assert.equal(normalizeAiChatConfig().enabled, false);
  assert.equal(normalizeAiChatConfig().maxContextMessages, 6);
  assert.equal(normalizeAiChatConfig().ttlMinutes, 15);
  assert.equal(normalizeAiChatConfig().cooldownSeconds, 30);
  assert.equal(normalizeAiChatConfig({ maxAnswerChars: 99999 }).maxAnswerChars, 1800);
  assert.equal(normalizeConversationLearningConfig({ maxMessages: 999 }).maxMessages, 50);
  assert.throws(() => normalizeAiChatConfig('{bad'), /JSON/);
});

test('expired persisted conversations cannot supply any model context', () => {
  assert.deepEqual(conversationHistory({ expiresAt: new Date(0), messages: [{ role: 'user', content: 'private data' }] }), []);
});

test('learning validates answer message provenance, ordering and current helper membership', () => {
  const pair = { questionMessageId: 'q', answerMessageIds: ['a'] };
  const rows = validateLearningPairs({ pairs: [pair] }, [question, staffAnswer]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].proposedAnswer, staffAnswer.content);
  assert.deepEqual(rows[0].sourceExamples[0].sourceMessageIds, ['q', 'a']);
  assert.equal(rows[0].sourceExamples[0].provenance[1].authorId, 'staff');
  assert.equal(validateLearningPairs({ pairs: [pair] }, [question, { ...staffAnswer, isHelper: false }]).length, 0);
  assert.equal(validateLearningPairs({ pairs: [pair] }, [question, { ...staffAnswer, timestamp: 0 }]).length, 0);
  assert.equal(validateLearningPairs({ pairs: [{ ...pair, answerMessageIds: ['invented'] }] }, [question, staffAnswer]).length, 0);
});

test('direct replies extract deterministically and never call a provider', async () => {
  let calls = 0;
  const complete = async () => { calls++; throw new Error('must not call a model'); };
  assert.equal((await extractConversationLearning([question, staffAnswer], {}, complete)).length, 1);
  assert.deepEqual(await extractConversationLearning([question, { ...staffAnswer, replyToMessageId: null }], {}, complete), []);
  assert.deepEqual(await extractConversationLearning([question, { ...staffAnswer, isBot: true }], {}, complete), []);
  assert.deepEqual(await extractConversationLearning([{ ...question, isBot: true }, staffAnswer], {}, complete), []);
  assert.deepEqual(await extractConversationLearning([{ ...question, content: 'Chúc mọi người vui vẻ.' }, staffAnswer], {}, complete), []);
  assert.equal(calls, 0);
});

test('credentials and common PII are redacted before candidate storage', async () => {
  const secret = 'Làm sao sửa lỗi password: abc123 email@example.com 0912345678 192.168.1.5 sk-abcdefghijklmnopqrstuvwxyz?';
  const candidates = await extractConversationLearning([{ ...question, content: secret }, staffAnswer]);
  assert.equal(candidates.length, 1);
  for (const value of ['abc123', 'email@example.com', '0912345678', '192.168.1.5', 'sk-abcdefghijklmnopqrstuvwxyz']) assert.equal(JSON.stringify(candidates).includes(value), false);
});

test('explicit member channel learning keeps private source visibility and publication confirmation', async () => {
  const message = { guild: { members: { me: 'bot' }, roles: { everyone: 'everyone' } }, author: { bot: false }, channelId,
    channel: { permissionsFor: subject => ({ has: () => subject === 'bot' }) } };
  assert.equal(isSelectedPublicChannel(message, [channelId]), false);
  assert.equal(isSelectedLearningChannel(message, [channelId]), true);
  assert.equal(isSelectedLearningChannel(message, []), false);
  const [candidate] = await extractConversationLearning([{ ...question, visibility: 'PRIVATE' }, staffAnswer]);
  assert.equal(candidate.sourceExamples[0].visibility, 'PRIVATE');
  assert.equal(candidate.sourceExamples[0].requiresPublicationConfirmation, true);
  assert.equal(candidate.sourceExamples[0].provenance.every(row => row.visibility === 'PRIVATE'), true);
});

test('resolved ticket requires actual verified staff and explicit publication confirmation with complete provenance', () => {
  const ticket = { id: 'ticket1', status: 'closed', creatorId: 'player', claimerId: 'unverified', channelId };
  const rows = [{ id: 'dbq', discordMessageId: 'q', authorId: 'player', content: question.content, timestamp: 1 }, { id: 'dba', discordMessageId: 'a', authorId: 'unverified', content: staffAnswer.content, timestamp: 2 }];
  assert.equal(extractResolvedTicketKnowledge(ticket, rows), null);
  const candidate = extractResolvedTicketKnowledge(ticket, rows, { staffIds: ['unverified'] });
  assert.equal(requiresPublicConfirmation(candidate), true);
  assert.equal(candidate.sourceExamples[0].visibility, 'PRIVATE');
  assert.deepEqual(candidate.sourceExamples[0].sourceMessageIds, ['q', 'a']);
});

test('Discord role/member overwrites apply correctly for source readability', () => {
  const guild = { id: guildId };
  const roles = [{ id: guildId, permissions: String(1024n | 65536n) }, { id: roleId, permissions: '0' }];
  const member = { user: { id: reviewerId }, roles: [roleId] };
  const channel = { permission_overwrites: [{ id: guildId, type: 0, deny: '1024', allow: '0' }, { id: roleId, type: 0, deny: '0', allow: '1024' }] };
  assert.equal(channelPermissions(guild, roles, member, channel).has(['ViewChannel', 'ReadMessageHistory']), true);
  channel.permission_overwrites.push({ id: reviewerId, type: 1, deny: '65536', allow: '0' });
  assert.equal(channelPermissions(guild, roles, member, channel).has(['ViewChannel', 'ReadMessageHistory']), false);
});

test('review checks current roles and all merged source channels, including revoked access', async () => {
  const candidate = { guildId, sourceChannelId: channelId, sourceExamples: [{ sourceChannelId: otherChannelId }] };
  assert.deepEqual(candidateSourceChannels(candidate), [channelId, otherChannelId]);
  let revokedRole = false;
  let revokedSource = false;
  const db = { guildConfig: { findUnique: async () => ({ smartLearnReviewerRoleIds: roleId }) }, staff: { findUnique: async () => null } };
  const read = async path => {
    if (path === `/guilds/${guildId}`) return { id: guildId };
    if (path.endsWith('/roles')) return [{ id: guildId, permissions: String(1024n | 65536n) }, { id: roleId, permissions: '0' }];
    if (path.includes('/members/')) return { user: { id: reviewerId }, roles: revokedRole ? [] : [roleId] };
    return { guild_id: guildId, permission_overwrites: revokedSource && path.endsWith(otherChannelId) ? [{ id: guildId, type: 0, deny: '65536', allow: '0' }] : [] };
  };
  assert.equal((await currentReviewerAccess(db, candidate, reviewerId, { read })).allowed, true);
  revokedSource = true;
  assert.equal((await currentReviewerAccess(db, candidate, reviewerId, { read })).allowed, false);
  revokedSource = false; revokedRole = true;
  assert.equal((await currentReviewerAccess(db, candidate, reviewerId, { read })).allowed, false);
  db.staff.findUnique = async () => ({ role: 'MOD' });
  assert.equal((await currentCandidateReadAccess(db, candidate, reviewerId, { read })).allowed, true);
  assert.equal((await currentReviewerAccess(db, candidate, reviewerId, { read })).allowed, false);
  revokedSource = true;
  assert.equal((await currentCandidateReadAccess(db, candidate, reviewerId, { read })).allowed, false);
});

test('new learning candidate stays pending and preserves every example instead of publishing', async () => {
  let stored;
  const db = { guildConfig: { findUnique: async () => ({ smartLearnEnabled: true }) }, knowledgeCandidate: { findUnique: async () => null, count: async () => 0, findMany: async () => [], create: async ({ data }) => { stored = data; return { id: 'new', ...data }; } }, knowledgeArticle: { findMany: async () => [], create: async () => { throw new Error('creation must never publish'); } } };
  const result = await createOrMergeCandidate(db, { guildId, question: question.content, proposedAnswer: staffAnswer.content, sourceChannelId: channelId, sourceExamples: [{ sourceMessageId: 'q1', provenance: [{ authorId: 'staff', messageId: 'a1', channelId }] }, { sourceMessageId: 'q2', provenance: [{ authorId: 'staff2', messageId: 'a2', channelId: otherChannelId }] }] });
  assert.equal(result.candidate.status, 'PENDING');
  assert.equal(JSON.parse(stored.sourceExamples).length, 2);
  assert.equal(JSON.parse(stored.sourceExamples)[1].provenance[0].messageId, 'a2');
});

test('public learning cannot borrow content from a private explicit knowledge target', async () => {
  let stored;
  const privateArticle = { id: 'private', visibility: 'STAFF', clusterKeys: '*', title: 'Internal answer', content: 'Private staff instructions', aliases: [] };
  const db = { guildConfig: { findUnique: async () => ({ smartLearnEnabled: true }) }, knowledgeCandidate: { findUnique: async () => null, count: async () => 0, findMany: async () => [], create: async ({ data }) => { stored = data; return { id: 'new', ...data }; } }, knowledgeArticle: { findUnique: async () => privateArticle } };
  await createOrMergeCandidate(db, { guildId, question: question.content, sourceChannelId: channelId, targetArticleId: privateArticle.id });
  assert.equal(stored.proposedAnswer, null);
  assert.equal(stored.targetArticleId, null);
  assert.equal(stored.candidateType, 'NEW_ARTICLE');
});

test('stored approvals from revoked reviewers do not count and private candidate stays pending without confirmation', async () => {
  const candidate = { id: 'candidate', guildId, sourceChannelId: channelId, sourceType: 'TICKET_RESOLUTION', question: question.content, proposedAnswer: staffAnswer.content, candidateType: 'NEW_ARTICLE', riskLevel: 'NORMAL', status: 'PENDING', learningScore: 0.9, sourceDiversity: 2, conflictScore: 0 };
  const reviews = [{ reviewerId: 'revoked', reviewerKind: 'ADMIN', action: 'APPROVE', publicationConfirmed: true, candidateFingerprint: candidateReviewFingerprint(candidate) }, { reviewerId: 'legacy', reviewerKind: 'ADMIN', action: 'APPROVE', publicationConfirmed: true, candidateFingerprint: '' }];
  const db = { knowledgeCandidate: { findUnique: async () => ({ ...candidate }), updateMany: async ({ data }) => { if (data.status === 'PUBLISHING') throw new Error('cannot claim publishing'); Object.assign(candidate, data); return { count: 1 }; } }, knowledgeReview: { upsert: async ({ create }) => reviews.push(create), findMany: async () => reviews }, guildConfig: { findUnique: async () => ({ smartLearnStaffVotesRequired: 1 }) } };
  db.$transaction = async callback => callback(db);
  const access = async (_db, _candidate, id) => ({ allowed: id !== 'revoked', isAdmin: false });
  const result = await reviewCandidate(db, 'candidate', { action: 'APPROVE', reviewerId, isAdmin: true }, { access });
  assert.equal(result.published, false);
  assert.equal(result.candidate.approvalCount, 1);
  assert.equal(result.candidate.status, 'PENDING');
  assert.equal(reviews.at(-1).reviewerKind, 'STAFF');
});

test('a review loaded before a concurrent private source merge cannot record or publish its stale approval', async () => {
  const candidate = { id: 'race', guildId, sourceChannelId: channelId, sourceType: 'PUBLIC_CONVERSATION', sourceExamples: '[]', question: question.content, proposedAnswer: staffAnswer.content, candidateType: 'NEW_ARTICLE', riskLevel: 'NORMAL', status: 'PENDING', learningScore: 0.9, sourceDiversity: 2, conflictScore: 0, updatedAt: new Date(0) };
  let voteWrites = 0;
  const db = { knowledgeCandidate: { findUnique: async () => ({ ...candidate }), updateMany: async ({ where, data }) => {
    const sameSnapshot = where.updatedAt.getTime() === candidate.updatedAt.getTime() && where.sourceExamples === candidate.sourceExamples;
    if (!sameSnapshot) return { count: 0 };
    Object.assign(candidate, data); return { count: 1 };
  } }, knowledgeReview: { upsert: async () => { voteWrites++; }, deleteMany: async () => { throw new Error('must not delete prior votes on stale edit'); } } };
  db.$transaction = async callback => callback(db);
  const access = async () => {
    candidate.sourceExamples = JSON.stringify([{ visibility: 'PRIVATE', requiresPublicationConfirmation: true, sourceChannelId: otherChannelId }]);
    candidate.updatedAt = new Date(1);
    return { allowed: true, isAdmin: true };
  };
  await assert.rejects(reviewCandidate(db, candidate.id, { action: 'ALTERNATIVE', answer: 'Nội dung đã sửa đủ dài.', reviewerId }, { access }), { code: 'CANDIDATE_CHANGED' });
  assert.equal(voteWrites, 0);
  assert.equal(candidate.proposedAnswer, staffAnswer.content);
});

test('review fingerprints bind answer and private provenance while ignoring display delivery references', () => {
  const candidate = { proposedAnswer: 'Verified answer', sourceExamples: JSON.stringify([{ provenance: [{ messageId: 'a1', channelId }] }]) };
  const fingerprint = candidateReviewFingerprint(candidate);
  assert.equal(candidateReviewFingerprint({ ...candidate, deliveryRefs: '[{"messageId":"new"}]', status: 'PUBLISHING' }), fingerprint);
  assert.notEqual(candidateReviewFingerprint({ ...candidate, proposedAnswer: 'Other answer' }), fingerprint);
  assert.notEqual(candidateReviewFingerprint({ ...candidate, sourceExamples: JSON.stringify([{ visibility: 'PRIVATE', provenance: [{ messageId: 'a1', channelId: otherChannelId }] }]) }), fingerprint);
});

test('deleted ticket source accepts only verified closed transcript and current ticket option access', async () => {
  const previousGuildId = process.env.GUILD_ID;
  process.env.GUILD_ID = guildId;
  try {
    const candidate = { guildId, sourceChannelId: channelId, sourceTicketId: 'ticket', sourceMessageId: 'discord-q', sourceType: 'TICKET_RESOLUTION', sourceExamples: JSON.stringify([{ sourceChannelId: channelId, sourceTicketId: 'ticket', sourceMessageIds: ['discord-q', 'discord-a'], provenance: [{ channelId, recordId: 'record-q', messageId: 'discord-q' }, { channelId, recordId: 'record-a', messageId: 'discord-a' }] }]) };
    const staff = { role: 'MOD', allowedOptions: 'allowed', permissions: { 'smartlearn.review': false } };
    const records = [{ id: 'record-q', discordMessageId: 'discord-q' }, { id: 'record-a', discordMessageId: 'discord-a' }];
    const db = { guildConfig: { findUnique: async () => ({ guildId }) }, staff: { findUnique: async () => staff }, ticket: { findUnique: async () => ({ id: 'ticket', status: 'closed', channelId, optionId: 'allowed' }) }, message: { findMany: async () => records } };
    assert.equal(await currentTranscriptAccess(db, candidate, channelId, { staff }), true);
    staff.allowedOptions = '!none';
    assert.equal(await currentTranscriptAccess(db, candidate, channelId, { staff }), false);
    staff.allowedOptions = 'allowed';
    const read = async path => {
      if (path === `/guilds/${guildId}`) return { id: guildId, owner_id: 'other' };
      if (path.endsWith('/roles')) return [{ id: guildId, permissions: '0' }];
      if (path.includes('/members/')) return { user: { id: reviewerId }, roles: [] };
      throw Object.assign(new Error('deleted channel'), { code: 10003 });
    };
    assert.equal((await currentReviewerAccess(db, candidate, reviewerId, { read, purpose: 'read' })).allowed, true);
    await assert.rejects(currentReviewerAccess(db, candidate, reviewerId, { purpose: 'read', read: async path => path.startsWith('/channels/') ? Promise.reject(Object.assign(new Error('forbidden'), { code: 50001 })) : read(path) }), { code: 50001 });
    records.pop();
    assert.equal(await currentTranscriptAccess(db, candidate, channelId, { staff }), false);
  } finally {
    if (previousGuildId === undefined) delete process.env.GUILD_ID; else process.env.GUILD_ID = previousGuildId;
  }
});

test('ordinary selected-channel chat is not retained for learning', async () => {
  let timers = 0;
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = () => { timers++; throw new Error('ordinary chat must not schedule buffers'); };
  try {
    const cfg = { smartLearnEnabled: true, conversationLearningConfig: { enabled: true, channelIds: [channelId] } };
    const message = { id: 'ordinary-chat', guild: { members: { me: {} }, roles: { everyone: {} } }, author: { id: 'player', bot: false }, channelId,
      channel: { permissionsFor: () => ({ has: () => true }) }, content: 'Hôm nay vui quá', client: { user: { id: 'bot' } } };
    assert.equal(queueAiSupportMessage(message, cfg), true);
    assert.equal(timers, 0);
    await stopAiSupportRuntime();
  } finally { globalThis.setTimeout = originalSetTimeout; }
});
