/**
 * src/smartlearn/knowledgeRetrieval.js
 * High-Precision Semantic/Hybrid Retrieval Ranking (Feature 13 - Milestone 4)
 *
 * Implements:
 * - Okapi BM25F multi-field scoring (Title 3.0, Keywords 2.5, Summary 1.5, Category 1.2, Content 1.0; k1=1.2, b=0.75, Laplace IDF, exact phrase bonus)
 * - Vector cosine similarity hybrid fusion (60/40), graceful fallback to pure BM25 when offline
 * - Strict Cluster Isolation: hard filter (Score = 0 for other clusters), cluster affinity boost (+20% for target cluster)
 * - Dynamic Form Context Boosting: extracts ticket formData (issue, reason, cause, item) for +10% to +25% boost
 * - Threshold calibration & Ambiguity detection (topGap < 0.04 between divergent categories)
 * - Exported APIs: retrieveKnowledge, rankKnowledgeArticles, extractFormSearchContext, filterAndScoreCluster, calculateBM25Score, calibrateRetrievalThresholds
 */

import { clamp, ngrams, normalizeText, tokenize } from '../intelligence/text.js';
import { articleFeedbackQuality, articleFreshness } from '../intelligence/evidenceQuality.js';
import { parseEmbedding } from '../intelligence/embeddingClient.js';

// ── Constants & Weights ──────────────────────────────────────────────────────

const BM25_K1 = 1.2;
const BM25_B = 0.75;

const FIELD_WEIGHTS = {
  title: 3.0,
  keywords: 2.5,
  summary: 1.5,
  category: 1.2,
  content: 1.0,
};

const STOPWORDS = new Set([
  'toi', 'minh', 'ban', 'la', 'bi', 'va', 'co', 'cua', 'cho', 'voi', 'nay', 'do',
  'khi', 'thi', 'mot', 'nhung', 'ma', 'sao', 'vay', 'roi', 'duoc', 'khong',
  'the', 'a', 'an', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'is', 'are',
]);

const SYNONYM_GROUPS = [
  ['mat do', 'mat vat pham', 'mat inventory', 'bay do', 'rollback', 'hoan do', 'hoan vat pham'],
  ['nap tien', 'thanh toan', 'chuyen khoan', 'mua xu', 'nap the', 'nap card', 'nap xu', 'donate'],
  ['staff', 'helper', 'admin', 'moderator', 'quan tri vien'],
  ['resource pack', 'texture', 'model', 'pack', 'respack'],
  ['su kien', 'event', 'boss', 'koth'],
  ['claim', 'xoa claim', 'unclaim', 'bao ve dat', 'trust', 'untrust', 'claim menu', 'cuoc vang'],
  ['tao dao', 'island', 'skyblock', 'is create', 'coop', 'moi vao dao'],
  ['sethome', 'home', 'rtp', 'dich chuyen', 'spawn', 'warp', 'tpa'],
  ['xac thuc', 'verify', 'lien ket', 'link discord'],
  ['mod cam', 'freecam', 'litematica', 'minimap', 'autoclick', 'xray'],
  ['tu tien', 'dot pha', 'linh khi', 'canh gioi'],
  ['khong vao duoc', 'mat ket noi', 'offline', 'connection', 'dis', 'crash'],
  ['cau ca', 'fishing', 'can cau'],
  ['ga', 'chicken', 'trung ga', 'o ga'],
  ['quest', 'nhiem vu'],
  ['mobcoin', 'soul'],
  ['cho dau gia', 'auction', 'ban do', 'ah'],
  ['dungeon', 'ai', 'boss dungeon'],
];

// Problem / Issue field keys in ticket formData
const PROBLEM_FIELD_KEYS = new Set([
  'issue', 'reason', 'cause', 'details', 'description', 'error', 'bug',
  'item', 'item_loss', 'lost_items', 'problem', 'noi_dung', 'ly_do', 'chi_tiet',
]);

// Categorical field keys in ticket formData
const CATEGORICAL_FIELD_KEYS = new Set([
  'server', 'cluster', 'category', 'type', 'service', 'payment_method', 'rank', 'cum', 'loai',
]);

// Entity / Metadata field keys to ignore for retrieval
const IGNORED_ENTITY_KEYS = new Set([
  'ign', 'username', 'player', 'discord_id', 'time', 'date', 'tx_hash', 'bill_id', 'coords',
  'account', 'pass', 'password', 'token', 'sdt', 'phone', 'email',
]);

// ── Helpers ──────────────────────────────────────────────────────────────────

function safeParseFormData(formData) {
  if (!formData) return {};
  if (typeof formData === 'object' && formData !== null && !Array.isArray(formData)) {
    return formData;
  }
  try {
    const parsed = JSON.parse(String(formData));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function expandKnowledgeQuery(query = '') {
  const normalized = normalizeText(query);
  const extras = [];
  for (const group of SYNONYM_GROUPS) {
    if (group.some((term) => normalized.includes(normalizeText(term)))) {
      extras.push(...group);
    }
  }
  return normalizeText([normalized, ...extras].join(' '));
}

function extractMeaningfulTokens(text = '') {
  return [...new Set(tokenize(text).filter((t) => !STOPWORDS.has(t) && t.length > 1))];
}

// ── Vector Cosine Similarity ─────────────────────────────────────────────────

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const av = Number(a[i]) || 0;
    const bv = Number(b[i]) || 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (!normA || !normB) return 0;
  return clamp(dot / (Math.sqrt(normA) * Math.sqrt(normB)), -1, 1);
}

// ── Dynamic Form Context Boosting ────────────────────────────────────────────

/**
 * Extracts and categorizes fields from ticket formData to enrich search context.
 *
 * @param {string|Object} formData
 * @param {Array<Object>} [optionFormFields=[]]
 * @returns {{ issueTokens: string[], categoryMatches: string[], extractedText: string }}
 */
export function extractFormSearchContext(formData, optionFormFields = []) {
  const parsed = safeParseFormData(formData);
  const issueTokens = new Set();
  const categoryMatches = new Set();
  const extractedPieces = [];

  for (const [key, rawValue] of Object.entries(parsed)) {
    // Prototype pollution defense
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (typeof rawValue === 'function') continue;

    const lowerKey = String(key).toLowerCase().replace(/[-_\s]+/g, '_');
    const valString = typeof rawValue === 'object' ? JSON.stringify(rawValue) : String(rawValue ?? '');
    if (!valString.trim() || IGNORED_ENTITY_KEYS.has(lowerKey)) continue;

    if (PROBLEM_FIELD_KEYS.has(lowerKey) || lowerKey.includes('issue') || lowerKey.includes('loi') || lowerKey.includes('ly_do')) {
      const tokens = extractMeaningfulTokens(valString);
      for (const t of tokens) issueTokens.add(t);
      extractedPieces.push(valString);
    } else if (CATEGORICAL_FIELD_KEYS.has(lowerKey)) {
      categoryMatches.add(normalizeText(valString));
      extractedPieces.push(valString);
    }
  }

  // Also check option form fields labels if provided
  for (const field of optionFormFields || []) {
    if (!field || typeof field !== 'object') continue;
    const id = String(field.id || '').toLowerCase();
    if (PROBLEM_FIELD_KEYS.has(id) && parsed[field.id]) {
      const tokens = extractMeaningfulTokens(String(parsed[field.id]));
      for (const t of tokens) issueTokens.add(t);
    }
  }

  return {
    issueTokens: [...issueTokens],
    categoryMatches: [...categoryMatches],
    extractedText: extractedPieces.join(' '),
  };
}

// ── Strict Cluster Isolation & Affinity ──────────────────────────────────────

/**
 * Filters articles according to clusterKey rules and calculates cluster multipliers.
 *
 * @param {Array<Object>} articles
 * @param {string|null} clusterKey
 * @param {Object} [options={}]
 * @returns {Array<{ article: Object, clusterMultiplier: number, allowed: boolean }>}
 */
export function filterAndScoreCluster(articles = [], clusterKey = null, { strict = true } = {}) {
  const normalizedTarget = clusterKey ? String(clusterKey).trim().toLowerCase() : null;

  return (Array.isArray(articles) ? articles : []).map((article) => {
    if (!article) return { article: null, clusterMultiplier: 0, allowed: false };

    const rawScopes = String(article.clusterKeys || article.clusterKey || '*');
    const scopes = rawScopes.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

    if (!normalizedTarget) {
      return { article, clusterMultiplier: 1.0, allowed: true };
    }

    const hasWildcard = scopes.includes('*');
    const hasExactTarget = scopes.includes(normalizedTarget);

    if (hasExactTarget) {
      // Direct exact cluster match -> +20% affinity boost
      return { article, clusterMultiplier: 1.20, allowed: true };
    }

    if (hasWildcard) {
      // General article across all clusters
      return { article, clusterMultiplier: 1.00, allowed: true };
    }

    // Article belongs to a different specific cluster!
    return {
      article,
      clusterMultiplier: 0,
      allowed: !strict ? false : false,
    };
  });
}

// ── Okapi BM25F Multi-Field Scoring ──────────────────────────────────────────

/**
 * Builds corpus statistics (document frequencies n(t) and average field lengths)
 * for a list of articles.
 *
 * @param {Array<Object>} articles
 * @returns {Object}
 */
export function buildCorpusStats(articles = []) {
  const N = Math.max(1, articles.length);
  const docFreq = new Map(); // token -> number of articles containing token
  const fieldLengths = { title: 0, keywords: 0, summary: 0, category: 0, content: 0 };

  for (const article of articles) {
    const tokensByField = {
      title: tokenize(article.title || ''),
      keywords: tokenize([article.keywords, ...(article.aliases || []).map((a) => a.phrase || a.normalized || '')].filter(Boolean).join(' ')),
      summary: tokenize(article.summary || ''),
      category: tokenize(article.category || ''),
      content: tokenize(article.content || ''),
    };

    const seenInDoc = new Set();
    for (const [field, tokens] of Object.entries(tokensByField)) {
      fieldLengths[field] += tokens.length;
      for (const t of tokens) seenInDoc.add(t);
    }
    for (const t of seenInDoc) {
      docFreq.set(t, (docFreq.get(t) || 0) + 1);
    }
  }

  const avgFieldLength = {
    title: Math.max(1, fieldLengths.title / N),
    keywords: Math.max(1, fieldLengths.keywords / N),
    summary: Math.max(1, fieldLengths.summary / N),
    category: Math.max(1, fieldLengths.category / N),
    content: Math.max(1, fieldLengths.content / N),
  };

  return { N, docFreq, avgFieldLength };
}

/**
 * Calculates Laplace-smoothed IDF for a token.
 * IDF(t) = ln(1 + (N - n(t) + 0.5) / (n(t) + 0.5))
 */
export function calculateLaplaceIDF(token, corpusStats) {
  const { N, docFreq } = corpusStats;
  const nt = docFreq.get(token) || 0;
  const idf = Math.log(1 + (N - nt + 0.5) / (nt + 0.5));
  return Math.max(0.05, idf);
}

/**
 * Calculates Okapi BM25F score across Title, Keywords, Summary, Category, Content.
 *
 * @param {Array<string>} queryTokens
 * @param {Object} article
 * @param {Object} corpusStats
 * @param {string} originalQuery
 * @returns {{ score: number, rawBM25: number, matchReasons: string[] }}
 */
export function calculateBM25Score(queryTokens = [], article = {}, corpusStats, originalQuery = '') {
  const normTitle = normalizeText(article.title || '');
  const normKeywords = normalizeText([
    article.keywords,
    ...(article.aliases || []).map((a) => a.phrase || a.normalized || ''),
  ].filter(Boolean).join(' '));
  const normSummary = normalizeText(article.summary || '');
  const normCategory = normalizeText(article.category || '');
  const normContent = normalizeText(article.content || '');

  const fields = {
    title: tokenize(normTitle),
    keywords: tokenize(normKeywords),
    summary: tokenize(normSummary),
    category: tokenize(normCategory),
    content: tokenize(normContent),
  };

  // Count frequencies per field
  const freqMaps = {};
  for (const [field, tokens] of Object.entries(fields)) {
    const map = new Map();
    for (const t of tokens) map.set(t, (map.get(t) || 0) + 1);
    freqMaps[field] = map;
  }

  let totalScore = 0;
  const matchReasons = [];

  for (const token of queryTokens) {
    if (!token || STOPWORDS.has(token)) continue;

    let weightedTF = 0;
    for (const [field, weight] of Object.entries(FIELD_WEIGHTS)) {
      const rawTF = freqMaps[field].get(token) || 0;
      if (rawTF > 0) {
        const len = fields[field].length;
        const avgLen = corpusStats.avgFieldLength[field] || 1;
        const normalizedTF = rawTF / (1 - BM25_B + BM25_B * (len / avgLen));
        weightedTF += weight * normalizedTF;
      }
    }

    if (weightedTF > 0) {
      const idf = calculateLaplaceIDF(token, corpusStats);
      const termScore = idf * ((weightedTF * (BM25_K1 + 1)) / (weightedTF + BM25_K1));
      totalScore += termScore;
      if (idf > 1.2) matchReasons.push(`high_idf_token:${token}`);
    }
  }

  // Exact phrase and n-gram bonuses
  const cleanOriginal = normalizeText(originalQuery);
  if (cleanOriginal.length >= 4) {
    if (normTitle.includes(cleanOriginal)) {
      totalScore += 2.5; // Strong boost for exact title phrase
      matchReasons.push('title_phrase');
    }
    if (normKeywords.includes(cleanOriginal)) {
      totalScore += 2.0;
      matchReasons.push('keyword_phrase');
    }
  }

  // Bigram overlap in content
  const queryBigrams = new Set(ngrams(cleanOriginal, 2));
  if (queryBigrams.size > 0) {
    const contentBigrams = new Set(ngrams(normContent, 2));
    let hits = 0;
    for (const bg of queryBigrams) {
      if (contentBigrams.has(bg)) hits += 1;
    }
    const bigramRatio = hits / queryBigrams.size;
    if (bigramRatio >= 0.4) {
      totalScore += bigramRatio * 1.0;
      matchReasons.push('content_bigram_overlap');
    }
  }

  return {
    rawBM25: totalScore,
    matchReasons: [...new Set(matchReasons)],
  };
}

// ── Threshold Calibration & Ambiguity Detection ──────────────────────────────

export function calibrateRetrievalThresholds(rankedArticles = [], { threshold = 0.3, minTopGap = 0.04 } = {}) {
  const top = rankedArticles[0] || null;
  const second = rankedArticles[1] || null;

  if (!top) {
    return {
      sufficient: false,
      confidence: 0,
      topScore: 0,
      topGap: 0,
      ambiguousSources: false,
      reasons: ['no_sources'],
      articleIds: [],
    };
  }

  const configuredFloor = clamp(Number(top.confidenceFloor || 0.3), 0.05, 0.95);
  const required = Math.max(clamp(Number(threshold || 0.3), 0.1, 0.95), configuredFloor);
  const topGap = second ? Math.max(0, top.score - second.score) : 1;
  const closeSources = Boolean(second && topGap < Math.max(0, Number(minTopGap || 0.04)));

  const differentCategories = Boolean(
    second &&
    top.category &&
    second.category &&
    normalizeText(top.category) !== normalizeText(second.category)
  );

  // Ambiguity occurs if close scores and divergent category/topics
  const ambiguousSources = Boolean(closeSources && differentCategories);

  let confidence = top.score;
  if (second) confidence = clamp(confidence + Math.min(0.05, topGap * 0.5));
  if (ambiguousSources) confidence = clamp(confidence - 0.15);

  const reasons = [];
  if (top.score < required) reasons.push('weak_top_source');
  if (ambiguousSources) reasons.push('ambiguous_competing_sources');
  if (!reasons.length) reasons.push('grounded');

  const sufficient = top.score >= required && confidence >= required && !ambiguousSources;

  return {
    sufficient,
    confidence: Number(confidence.toFixed(4)),
    topScore: Number(top.score.toFixed(4)),
    topGap: Number(topGap.toFixed(4)),
    ambiguousSources,
    reasons,
    articleIds: rankedArticles.slice(0, 4).map((r) => r.id).filter(Boolean),
  };
}

// ── Core Ranking Function ───────────────────────────────────────────────────

/**
 * Ranks knowledge articles using hybrid BM25F + Vector embeddings, cluster isolation,
 * form context boosting, and quality weighting.
 *
 * @param {string} query
 * @param {Array<Object>} articles
 * @param {Object} [options={}]
 * @returns {Array<Object>}
 */
export function rankKnowledgeArticles(query, articles = [], options = {}) {
  const {
    clusterKey = null,
    strictClusterIsolation = true,
    formData = null,
    option = null,
    queryEmbedding = null,
    queryEmbeddingModel = null,
    limit = 5,
    threshold = 0.3,
    minTopGap = 0.04,
    now = Date.now(),
    freshnessDays = 180,
  } = options;

  const validArticles = (Array.isArray(articles) ? articles : []).filter((a) => a && a.enabled !== false);
  if (!validArticles.length) return [];

  // 1. Strict Cluster Isolation
  const clusterScored = filterAndScoreCluster(validArticles, clusterKey, { strict: strictClusterIsolation });
  const allowedArticles = clusterScored.filter((item) => item.allowed && item.clusterMultiplier > 0);
  if (!allowedArticles.length) return [];

  // 2. Extract Form Context
  const formSearchContext = extractFormSearchContext(formData, option?.formFields);
  const formIssueTokens = formSearchContext.issueTokens;

  // 3. Build Corpus Stats for BM25F
  const targetArticles = allowedArticles.map((item) => item.article);
  const corpusStats = buildCorpusStats(targetArticles);

  // Expand query with synonyms & form context
  const expandedQuery = expandKnowledgeQuery(query);
  const queryTokens = extractMeaningfulTokens([expandedQuery, formSearchContext.extractedText].join(' '));

  // Compute Raw BM25 scores
  const bm25Results = targetArticles.map((article) => {
    return calculateBM25Score(queryTokens, article, corpusStats, query);
  });

  // Find max BM25 score for normalization
  const maxRawBM25 = Math.max(1, ...bm25Results.map((r) => r.rawBM25));

  // 4. Score each article with Hybrid Fusion & Multipliers
  const ranked = allowedArticles.map((item, idx) => {
    const article = item.article;
    const bm25Result = bm25Results[idx];
    const normalizedBM25 = clamp(bm25Result.rawBM25 / maxRawBM25, 0, 1);

    // Vector Semantic Cosine Similarity
    let semanticScore = 0;
    const hasVector = Array.isArray(queryEmbedding) && queryEmbedding.length > 0;
    if (hasVector && (!queryEmbeddingModel || article.embeddingModel === queryEmbeddingModel)) {
      const articleVector = parseEmbedding(article.embedding);
      if (articleVector && articleVector.length === queryEmbedding.length) {
        const rawCosine = cosineSimilarity(queryEmbedding, articleVector);
        // Calibrated [0, 1] scaling
        semanticScore = clamp((rawCosine - 0.15) / 0.80, 0, 1);
      }
    }

    // Hybrid Fusion (60/40) or fallback to 100% BM25
    const hasSemantic = semanticScore > 0;
    const hybridScore = hasSemantic
      ? clamp(normalizedBM25 * 0.60 + semanticScore * 0.40)
      : normalizedBM25;

    // Form Context Multiplier
    let formMultiplier = 1.0;
    if (formIssueTokens.length > 0) {
      const articleKWTokens = new Set(tokenize(article.keywords || ''));
      const articleTitleTokens = new Set(tokenize(article.title || ''));
      let overlapCount = 0;
      for (const t of formIssueTokens) {
        if (articleKWTokens.has(t) || articleTitleTokens.has(t)) overlapCount += 1;
      }
      const matchRatio = overlapCount / formIssueTokens.length;
      if (matchRatio > 0) {
        formMultiplier += Math.min(0.25, matchRatio * 0.35);
      }
    }
    // Option category matching
    const optCategory = normalizeText(option?.name || option?.category || '');
    if (optCategory && article.category && normalizeText(article.category).includes(optCategory)) {
      formMultiplier += 0.10;
    }

    // Quality & Freshness Multiplier
    const quality = articleFeedbackQuality(article);
    const freshness = articleFreshness(article, freshnessDays, now);
    const pinnedBonus = article.pinned ? 0.05 : 0;
    const reviewPenalty = article.reviewDueAt && new Date(article.reviewDueAt).getTime() <= now ? 0.12 : 0;
    const qualityMultiplier = clamp(0.85 + quality * 0.15 + freshness * 0.10 + pinnedBonus - reviewPenalty, 0.4, 1.25);

    // Final Calibrated Score
    const finalScore = clamp(
      hybridScore * item.clusterMultiplier * formMultiplier * qualityMultiplier,
      0,
      1
    );

    const matchReasons = [...bm25Result.matchReasons];
    if (item.clusterMultiplier > 1.0) matchReasons.push('cluster_affinity_boost');
    if (formMultiplier > 1.0) matchReasons.push('form_context_boosted');
    if (hasSemantic) matchReasons.push('dense_vector_matched');

    return {
      ...article,
      score: Number(finalScore.toFixed(4)),
      bm25Score: Number(normalizedBM25.toFixed(4)),
      semanticScore: Number(semanticScore.toFixed(4)),
      clusterMultiplier: item.clusterMultiplier,
      formMultiplier: Number(formMultiplier.toFixed(2)),
      qualityMultiplier: Number(qualityMultiplier.toFixed(2)),
      matchReasons: [...new Set(matchReasons)],
    };
  });

  // Filter by threshold & confidenceFloor and sort descending
  return ranked
    .filter((a) => a.score >= Math.max(threshold, Number(a.confidenceFloor || 0.3)))
    .sort((a, b) => b.score - a.score || Number(b.version || 0) - Number(a.version || 0))
    .slice(0, Math.max(1, Math.min(20, Number(limit) || 5)));
}

// ── High-Level Entry Point: retrieveKnowledge ──────────────────────────────

/**
 * Top-level retrieval function returning ranked articles, evidence object, and metadata.
 *
 * @param {string} query
 * @param {Array<Object>} articles
 * @param {Object} [options={}]
 * @returns {Promise<{ results: Array<Object>, evidence: Object, metadata: Object }>}
 */
export async function retrieveKnowledge(query, articles = [], options = {}) {
  const ranked = rankKnowledgeArticles(query, articles, options);
  const evidence = calibrateRetrievalThresholds(ranked, {
    threshold: options.threshold ?? 0.3,
    minTopGap: options.minTopGap ?? 0.04,
  });

  const metadata = {
    totalEvaluated: Array.isArray(articles) ? articles.length : 0,
    resultsCount: ranked.length,
    clusterApplied: options.clusterKey || null,
    formFieldsApplied: options.formData ? Object.keys(safeParseFormData(options.formData)) : [],
    embeddingsUsed: Boolean(options.queryEmbedding && options.queryEmbedding.length > 0),
  };

  return {
    results: ranked,
    evidence,
    metadata,
  };
}
