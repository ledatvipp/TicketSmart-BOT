import { clamp, normalizeText, tokenize } from './text.js';
import { hasNegationMismatch, negatedConcepts } from '../smartlearn/smartLearnQualityGate.js';

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function articleFeedbackQuality(article = {}) {
  const helpful = Math.max(0, finite(article.helpfulCount));
  const unhelpful = Math.max(0, finite(article.unhelpfulCount));
  const votes = helpful + unhelpful;
  const bayesian = votes ? (helpful + 2) / (votes + 4) : 0.75;
  const configured = finite(article.qualityScore, bayesian);
  // qualityScore vẫn là tín hiệu do staff quản lý; feedback làm mềm để tránh 1 vote làm tụt mạnh.
  return clamp(configured * 0.72 + bayesian * 0.28);
}

export function articleFreshness(article = {}, freshnessDays = 180, now = Date.now()) {
  const source = article.lastReviewedAt || article.updatedAt || article.createdAt;
  if (!source) return 0.75;
  const timestamp = new Date(source).getTime();
  if (!Number.isFinite(timestamp)) return 0.75;
  const ageDays = Math.max(0, (now - timestamp) / 86_400_000);
  const horizon = Math.max(7, finite(freshnessDays, 180));
  if (ageDays <= horizon * 0.5) return 1;
  if (ageDays <= horizon) return clamp(1 - ((ageDays - horizon * 0.5) / (horizon * 0.5)) * 0.18);
  // Sau review horizon, giảm từ từ chứ không loại bỏ kiến thức evergreen.
  return clamp(0.82 * Math.exp(-(ageDays - horizon) / (horizon * 3)), 0.45, 0.82);
}

function tokenOverlap(a = '', b = '') {
  const left = new Set(tokenize(normalizeText(a), { fuzzy: false }));
  const right = new Set(tokenize(normalizeText(b), { fuzzy: false }));
  if (!left.size || !right.size) return 0;
  let common = 0;
  for (const token of left) if (right.has(token)) common += 1;
  return common / Math.max(1, Math.min(left.size, right.size));
}

function sourceTopic(article = {}) {
  return [article.category, article.title, article.summary].filter(Boolean).join(' ');
}

export function detectEvidenceConflict(articleA = {}, articleB = {}) {
  if (!articleA || !articleB) return { hasConflict: false, conflictingConcepts: [] };
  const textA = [articleA.title, articleA.summary, articleA.content].filter(Boolean).join(' ');
  const textB = [articleB.title, articleB.summary, articleB.content].filter(Boolean).join(' ');

  const mismatch = hasNegationMismatch(textA, textB);
  if (mismatch) {
    const conceptsA = negatedConcepts(textA);
    const conceptsB = negatedConcepts(textB);
    const conflicting = [...new Set([...conceptsA, ...conceptsB])];
    return { hasConflict: true, conflictingConcepts: conflicting };
  }

  // Polarity check between overlapping articles
  const normA = normalizeText(textA, { fuzzy: false });
  const normB = normalizeText(textB, { fuzzy: false });
  const positiveMarkers = ['duoc phep', 'cho phep', 'hop le', 'chap nhan'];
  const negativeMarkers = ['cam', 'nghiem cam', 'khong duoc', 'khong cho phep', 'tu choi'];

  const hasPosA = positiveMarkers.some((m) => normA.includes(m));
  const hasNegA = negativeMarkers.some((m) => normA.includes(m));
  const hasPosB = positiveMarkers.some((m) => normB.includes(m));
  const hasNegB = negativeMarkers.some((m) => normB.includes(m));

  const overlap = tokenOverlap(sourceTopic(articleA), sourceTopic(articleB));
  if (overlap >= 0.35 && ((hasPosA && hasNegB) || (hasNegA && hasPosB))) {
    return { hasConflict: true, conflictingConcepts: ['polarity_conflict'] };
  }

  return { hasConflict: false, conflictingConcepts: [] };
}

export function calculateFactualCoverage(query = '', sources = []) {
  if (!query) return 1.0;
  const sourceList = Array.isArray(sources) ? sources : [sources];
  const combinedSourceText = sourceList
    .map((s) => [s?.title, s?.summary, s?.keywords, s?.content].filter(Boolean).join(' '))
    .join(' ');
  const sourceTokens = new Set(tokenize(normalizeText(combinedSourceText, { fuzzy: false }), { fuzzy: false }));

  const STOPWORDS_FACTUAL = new Set([
    'toi', 'minh', 'ban', 'la', 'bi', 'va', 'co', 'cua', 'cho', 'voi', 'nay', 'do',
    'khi', 'thi', 'mot', 'nhung', 'ma', 'sao', 'vay', 'roi', 'duoc', 'khong', 'the',
    'giup', 'lam', 'nao', 'o', 'dau', 'nhu', 'the', 'nao', 'ai', 'ad', 'admin',
  ]);

  const queryTokens = tokenize(normalizeText(query, { fuzzy: false }), { fuzzy: false })
    .filter((t) => !STOPWORDS_FACTUAL.has(t) && t.length > 2);

  if (queryTokens.length === 0) return 1.0;

  let matched = 0;
  for (const token of queryTokens) {
    if (sourceTokens.has(token)) matched += 1;
  }
  return matched / queryTokens.length;
}

export function evidenceScoreForArticle(article = {}, { freshnessDays = 180, now = Date.now() } = {}) {
  const retrieval = clamp(finite(article.score));
  const quality = articleFeedbackQuality(article);
  const freshness = articleFreshness(article, freshnessDays, now);
  const pinnedBonus = article.pinned ? 0.025 : 0;
  const lifecyclePenalty = article.status && article.status !== 'PUBLISHED' ? 0.08 : 0;
  const reviewDueAt = article.reviewDueAt ? new Date(article.reviewDueAt).getTime() : null;
  const reviewOverdue = Number.isFinite(reviewDueAt) && reviewDueAt <= now;
  const reviewPenalty = reviewOverdue ? 0.12 : 0;
  const score = clamp(retrieval * 0.70 + quality * 0.20 + freshness * 0.10 + pinnedBonus - lifecyclePenalty - reviewPenalty);
  return { score, retrieval, quality, freshness, reviewOverdue };
}

/**
 * Đánh giá độ mạnh của bằng chứng trước khi cho AI trả lời.
 * Không dùng model để tự chấm chính nó; score này hoàn toàn deterministic.
 */
export function evaluateKnowledgeEvidence(results = [], {
  minScore = 0.50,
  minTopGap = 0.04,
  freshnessDays = 180,
  now = Date.now(),
  query = '',
  clusterKey = null,
  minFactualCoverage = 0.30,
} = {}) {
  const rows = (Array.isArray(results) ? results : [])
    .filter(Boolean)
    .map((article) => ({ article, ...evidenceScoreForArticle(article, { freshnessDays, now }) }))
    .sort((a, b) => b.score - a.score);

  if (!rows.length) {
    return {
      sufficient: false,
      confidence: 0,
      evidenceScore: 0,
      topScore: 0,
      topGap: 0,
      ambiguousSources: false,
      conflictingSources: false,
      factualCoverage: 0,
      clusterMismatch: false,
      reasons: ['no_sources'],
      articleIds: [],
    };
  }

  const top = rows[0];
  const second = rows[1] || null;
  const configuredFloor = clamp(finite(top.article.confidenceFloor, 0.3), 0.05, 0.95);
  const required = Math.max(clamp(finite(minScore, 0.5), 0.2, 0.95), configuredFloor);
  const topGap = second ? Math.max(0, top.score - second.score) : 1;
  const closeSources = Boolean(second && topGap < Math.max(0, finite(minTopGap, 0.04)));
  const topicOverlap = second ? tokenOverlap(sourceTopic(top.article), sourceTopic(second.article)) : 1;
  const differentCategories = Boolean(
    second
    && top.article.category
    && second.article.category
    && normalizeText(top.article.category) !== normalizeText(second.article.category),
  );
  // Ambiguity khi hai nguồn gần điểm nhau nhưng khác danh mục hoặc topic rời rạc
  const ambiguousSources = closeSources && (differentCategories || topicOverlap < 0.28);

  // Check evidence conflict between top 1 and top 2
  let conflictingSources = false;
  if (second && second.score >= Math.max(0.3, required * 0.7)) {
    const conflictCheck = detectEvidenceConflict(top.article, second.article);
    if (conflictCheck.hasConflict) {
      conflictingSources = true;
    }
  }

  // Check factual coverage against query
  const factualCoverage = calculateFactualCoverage(query, [top.article, second?.article].filter(Boolean));
  const queryTokensCount = tokenize(normalizeText(query, { fuzzy: false }), { fuzzy: false })
    .filter((t) => t.length > 2).length;
  const lowFactualCoverage = Boolean(query && queryTokensCount >= 2 && factualCoverage < minFactualCoverage);

  // Check cluster mismatch
  let clusterMismatch = false;
  if (clusterKey) {
    const normCluster = String(clusterKey).trim().toLowerCase();
    const scopes = String(top.article.clusterKeys || top.article.clusterKey || '*').toLowerCase().split(',').map((s) => s.trim());
    if (!scopes.includes('*') && !scopes.includes(normCluster)) {
      clusterMismatch = true;
    }
  }

  let confidence = top.score;
  if (second) confidence = clamp(confidence + Math.min(0.05, topGap * 0.5));
  if (ambiguousSources) confidence = clamp(confidence - 0.12);
  if (conflictingSources) confidence = clamp(confidence - 0.25);
  if (lowFactualCoverage) confidence = clamp(confidence - 0.15);
  if (clusterMismatch) confidence = clamp(confidence - 0.30);
  if (top.quality < 0.5) confidence = clamp(confidence - 0.08);
  if (top.freshness < 0.55) confidence = clamp(confidence - 0.05);

  const reasons = [];
  if (top.score < required) reasons.push('weak_top_source');
  if (conflictingSources) reasons.push('conflicting_sources');
  if (lowFactualCoverage) reasons.push('missing_factual_coverage');
  if (clusterMismatch) reasons.push('cluster_mismatch');
  if (top.quality < 0.45) reasons.push('low_quality_source');
  if (top.freshness < 0.5) reasons.push('stale_source');
  if (top.reviewOverdue) reasons.push('review_overdue');
  if (ambiguousSources) reasons.push('ambiguous_sources');
  if (!reasons.length) reasons.push('grounded');

  const sufficient = top.score >= required
    && confidence >= required
    && top.quality >= 0.4
    && !top.reviewOverdue
    && !ambiguousSources
    && !conflictingSources
    && !lowFactualCoverage
    && !clusterMismatch;

  return {
    sufficient,
    confidence: Number(confidence.toFixed(4)),
    evidenceScore: top.score,
    topScore: top.score,
    topGap,
    requiredScore: required,
    topQuality: top.quality,
    topFreshness: top.freshness,
    ambiguousSources,
    conflictingSources,
    factualCoverage: Number(factualCoverage.toFixed(4)),
    clusterMismatch,
    reasons,
    articleIds: rows.slice(0, 4).map((row) => row.article.id).filter(Boolean),
    sourceScores: rows.slice(0, 4).map((row) => ({
      id: row.article.id,
      score: Number(row.score.toFixed(4)),
      retrieval: Number(row.retrieval.toFixed(4)),
      quality: Number(row.quality.toFixed(4)),
      freshness: Number(row.freshness.toFixed(4)),
      reviewOverdue: Boolean(row.reviewOverdue),
    })),
  };
}
