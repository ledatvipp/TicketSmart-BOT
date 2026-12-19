import { classifyWithRules } from '../intelligence/ruleEngine.js';
import { normalizeText } from '../intelligence/text.js';
import { detectCluster } from '../clusters/clusterCatalog.js';
import { redactLearningText } from './resolvedTicketLearning.js';
import {
  isCasualOrBanterQuestion,
  isCasualOrBanterAnswer,
  canonicalizeVietnameseQuestion,
  polishVietnameseAnswer,
  extractTechnicalKeywords,
} from './smartLearnQualityGate.js';

const GAMEPLAY_QUESTION_RE = /\b(lam sao|the nao|nhu the nao|kieu gi|o dau|tai sao|cach|lenh gi|lenh nao|giup|loi|ho tro|claim|xoa claim|tao dao|sethome|nap the|nap tien|chuyen xu|xac thuc|verify|unban|khang cao|boss|koth|event|su kien|dungeon|cau ca|nuoi ga|tu tien|dot pha|boxpvp|giftcode|nhap code)\b/;

export function isLearningQuestion(content) {
  const raw = String(content || '').trim();
  if (raw.length < 8) return false;
  if (isCasualOrBanterQuestion(raw)) return false;

  const text = normalizeText(raw);
  const intent = classifyWithRules(raw);
  return (
    /\?/.test(raw)
    || GAMEPLAY_QUESTION_RE.test(text)
    || (intent.key !== 'UNKNOWN_SUPPORT' && intent.confidence >= 0.7)
  );
}

export function isMeaningfulHelperAnswer(content, { allowConciseCommand = false } = {}) {
  const raw = redactLearningText(content, 4000);
  const hasSlashOrLink = /(?<![a-zA-Z0-9])\/[a-zA-Z][a-zA-Z0-9_-]{1,}|<#\d{15,22}>|https?:\/\/\S+/i.test(raw);
  const minLength = allowConciseCommand && hasSlashOrLink ? 6 : 16;
  if (raw.length < minLength) return false;
  if (isCasualOrBanterAnswer(raw)) return false;
  const compact = raw.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (['ok', 'oke', 'okay', 'done', 'xong', 'da xong', 'đã xong', 'da xu ly', 'đã xử lý', 'fixed'].includes(compact)) {
    return false;
  }
  return true;
}

export function validateLearningPairs(data, messages, { allowThreadContext = false, canonicalizeQuestion = false } = {}) {
  const rows = new Map((messages || []).map((row) => [row.id, row]));
  return (Array.isArray(data?.pairs) ? data.pairs : []).slice(0, 5).flatMap((pair) => {
    const question = rows.get(pair.questionMessageId);
    const extraQuestionIds = Array.isArray(pair.extraQuestionMessageIds)
      ? pair.extraQuestionMessageIds.filter((id) => rows.has(id))
      : [];
    const extraQuestions = extraQuestionIds.map((id) => rows.get(id)).filter(Boolean);
    const ids = [...new Set(Array.isArray(pair.answerMessageIds) ? pair.answerMessageIds : [])];
    const answers = ids.map((id) => rows.get(id));

    const combinedQuestionRaw = [question, ...extraQuestions]
      .filter(Boolean)
      .map((r) => String(r.content || '').trim())
      .filter(Boolean)
      .join(' ');

    if (
      !question
      || question.isHelper
      || question.isBot
      || !isLearningQuestion(allowThreadContext ? combinedQuestionRaw : question.content)
      || !ids.length
      || answers.some((row, idx) => {
        if (!row?.isHelper || row.isBot || row.channelId !== question.channelId || row.timestamp <= question.timestamp) {
          return true;
        }
        if (row.replyToMessageId === question.id || extraQuestionIds.includes(row.replyToMessageId)) return false;
        if (!allowThreadContext) return true;
        // Cho phép gom tin nhắn nối tiếp của Helper trong cùng luồng hội thoại (kiểu SkyBotNet)
        if (idx === 0 && !row.replyToMessageId) return false;
        if (idx > 0 && (!row.replyToMessageId || row.replyToMessageId === answers[0]?.id)) return false;
        return true;
      })
    ) {
      return [];
    }

    const rawAnswer = answers.map((row) => redactLearningText(row.content, 1800)).join('\n\n');
    if (!isMeaningfulHelperAnswer(rawAnswer, { allowConciseCommand: allowThreadContext })) return [];

    const redactedQuestion = redactLearningText(allowThreadContext ? combinedQuestionRaw : question.content, 1500);
    const finalQuestion = canonicalizeQuestion
      ? canonicalizeVietnameseQuestion(pair.proposedQuestion || redactedQuestion)
      : redactedQuestion;
    const finalAnswer = pair.proposedAnswer
      ? polishVietnameseAnswer(redactLearningText(pair.proposedAnswer, 5000))
      : (canonicalizeQuestion ? polishVietnameseAnswer(rawAnswer) : rawAnswer.slice(0, 5000));

    const allQuestionRows = [question, ...extraQuestions];
    const allMessageIds = [...new Set([...allQuestionRows.map((r) => r.id), ...ids])];
    const visibility = [...allQuestionRows, ...answers].every((row) => row.visibility === 'PUBLIC') ? 'PUBLIC' : 'PRIVATE';

    const enrichedMeta = {};
    if (canonicalizeQuestion) {
      const detectedIntent = classifyWithRules(`${finalQuestion} ${finalAnswer}`);
      if (detectedIntent?.key && detectedIntent.key !== 'UNKNOWN_SUPPORT' && detectedIntent.confidence >= 0.55) {
        enrichedMeta.intentKey = detectedIntent.key;
      }
      const detectedCluster = detectCluster(`${finalQuestion} ${finalAnswer}`, { channelId: question.channelId });
      if (detectedCluster?.cluster?.key && detectedCluster.confidence >= 0.75) {
        enrichedMeta.clusterKey = detectedCluster.cluster.key;
      }
      const techKw = extractTechnicalKeywords(finalQuestion, finalAnswer);
      const intentKw = Array.isArray(detectedIntent?.faqTerms) ? detectedIntent.faqTerms : [];
      const mergedKw = [...new Set([...techKw, ...intentKw])].join(',');
      if (mergedKw) enrichedMeta.proposedKeywords = mergedKw;
    }

    return [{
      question: finalQuestion,
      proposedAnswer: finalAnswer,
      proposedTitle: finalQuestion.slice(0, 150),
      ...enrichedMeta,
      sourceType: 'PUBLIC_CONVERSATION',
      sourceChannelId: question.channelId,
      sourceMessageId: question.id,
      sourceUserId: question.authorId,
      sourceConfidence: 0.88,
      evidenceScore: 0.92,
      sourceExamples: [{
        question: redactedQuestion,
        sourceType: 'PUBLIC_CONVERSATION',
        visibility,
        redacted: true,
        requiresPublicationConfirmation: visibility !== 'PUBLIC',
        sourceChannelId: question.channelId,
        sourceMessageId: question.id,
        sourceUserId: question.authorId,
        sourceMessageIds: allMessageIds,
        answerAuthorIds: answers.map((row) => row.authorId),
        provenance: [...allQuestionRows, ...answers].map((row) => ({
          messageId: row.id,
          channelId: row.channelId,
          authorId: row.authorId,
          isHelper: row.isHelper,
          visibility,
        })),
      }],
    }];
  });
}

export async function extractConversationLearning(messages, options = {}) {
  const sorted = [...(messages || [])].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  const allowThreadContext = Boolean(options?.allowThreadContext);
  const canonicalizeQuestion = Boolean(options?.canonicalizeQuestion ?? options?.allowThreadContext);
  const byId = new Map(sorted.map((r) => [r.id, r]));

  // 1. Gom các câu trả lời Reply trực tiếp vào cùng 1 câu hỏi (kèm các câu giải thích nối tiếp của cùng Helper)
  const groupedByQuestion = new Map();
  const extraQuestionsByRoot = new Map();
  const usedAnswerIds = new Set();
  const usedQuestionIds = new Set();

  for (let i = 0; i < sorted.length; i += 1) {
    const row = sorted[i];
    if (!row?.isHelper || row.isBot || !row.replyToMessageId) continue;
    let qId = row.replyToMessageId;
    const targetQ = byId.get(qId);

    // Nếu Helper bấm Reply vào câu chào/mở đầu ("ad ơi cho em hỏi"), tự tìm câu hỏi thật sự ngay sau đó của cùng người chơi
    if (allowThreadContext && targetQ && !targetQ.isHelper && !targetQ.isBot && !isLearningQuestion(targetQ.content)) {
      const qIdx = sorted.findIndex((r) => r.id === qId);
      if (qIdx >= 0) {
        for (let k = qIdx + 1; k < i; k += 1) {
          const followUpQ = sorted[k];
          if (
            followUpQ
            && followUpQ.authorId === targetQ.authorId
            && followUpQ.channelId === targetQ.channelId
            && !followUpQ.isHelper
            && !followUpQ.isBot
            && (followUpQ.timestamp || 0) - (targetQ.timestamp || 0) <= 45_000
            && isLearningQuestion(`${targetQ.content} ${followUpQ.content}`)
          ) {
            if (!extraQuestionsByRoot.has(qId)) extraQuestionsByRoot.set(qId, []);
            extraQuestionsByRoot.get(qId).push(followUpQ.id);
            usedQuestionIds.add(followUpQ.id);
            break;
          }
        }
      }
    }

    if (!groupedByQuestion.has(qId)) groupedByQuestion.set(qId, []);
    groupedByQuestion.get(qId).push(row.id);
    usedAnswerIds.add(row.id);
    usedQuestionIds.add(qId);

    // Nếu allowThreadContext = true, gom thêm tin nhắn tiếp theo của cùng Helper gửi ngay sau đó (trong 90s)
    if (allowThreadContext) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const nextRow = sorted[j];
        if (!nextRow || nextRow.channelId !== row.channelId) continue;
        if ((nextRow.timestamp || 0) - (row.timestamp || 0) > 90_000) break;
        if (nextRow.authorId === row.authorId && nextRow.isHelper && !nextRow.isBot && !nextRow.replyToMessageId) {
          groupedByQuestion.get(qId).push(nextRow.id);
          usedAnswerIds.add(nextRow.id);
        } else if (!nextRow.isHelper && isLearningQuestion(nextRow.content)) {
          break;
        }
      }
    }
  }

  // 2. Kiểu SkyBotNet: Nếu Helper trả lời trực tiếp ngay sau câu hỏi của người chơi trong kênh (không bấm nút Reply)
  if (allowThreadContext) {
    for (let i = 0; i < sorted.length; i += 1) {
      const qRow = sorted[i];
      if (!qRow || qRow.isHelper || qRow.isBot || usedQuestionIds.has(qRow.id)) continue;

      // Gom các dòng câu hỏi liên tiếp của cùng 1 người chơi trong vòng 35s
      const extraQIds = [];
      let combinedQContent = String(qRow.content || '');
      for (let k = i + 1; k < sorted.length; k += 1) {
        const nextMsg = sorted[k];
        if (!nextMsg || nextMsg.channelId !== qRow.channelId) continue;
        if ((nextMsg.timestamp || 0) - (qRow.timestamp || 0) > 35_000) break;
        if (nextMsg.isHelper) break;
        if (nextMsg.authorId === qRow.authorId && !nextMsg.isBot && !usedQuestionIds.has(nextMsg.id)) {
          extraQIds.push(nextMsg.id);
          combinedQContent += ` ${nextMsg.content || ''}`;
        }
      }

      if (!isLearningQuestion(combinedQContent)) continue;
      if (groupedByQuestion.has(qRow.id)) continue;

      const helperAnswerIds = [];
      const lastQTimestamp = extraQIds.length ? (byId.get(extraQIds.at(-1))?.timestamp || qRow.timestamp) : qRow.timestamp;
      for (let j = i + 1; j < sorted.length; j += 1) {
        const nextRow = sorted[j];
        if (!nextRow || nextRow.channelId !== qRow.channelId || extraQIds.includes(nextRow.id)) continue;
        if ((nextRow.timestamp || 0) - (lastQTimestamp || 0) > 120_000) break;
        if (!nextRow.isHelper && nextRow.authorId !== qRow.authorId && isLearningQuestion(nextRow.content)) {
          break; // Đã sang câu hỏi của người chơi khác
        }
        if (nextRow.isHelper && !nextRow.isBot && !nextRow.replyToMessageId && !usedAnswerIds.has(nextRow.id)) {
          helperAnswerIds.push(nextRow.id);
          usedAnswerIds.add(nextRow.id);
        }
      }
      if (helperAnswerIds.length > 0) {
        groupedByQuestion.set(qRow.id, helperAnswerIds);
        usedQuestionIds.add(qRow.id);
        for (const id of extraQIds) usedQuestionIds.add(id);
        if (extraQIds.length > 0) extraQuestionsByRoot.set(qRow.id, extraQIds);
      }
    }
  }

  const pairs = [...groupedByQuestion.entries()].map(([questionMessageId, answerMessageIds]) => ({
    questionMessageId,
    extraQuestionMessageIds: extraQuestionsByRoot.get(questionMessageId) || [],
    answerMessageIds,
  }));

  return validateLearningPairs({ pairs }, sorted, { allowThreadContext, canonicalizeQuestion });
}
