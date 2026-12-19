import { clamp, ngrams, normalizeText, tokenize } from './text.js';
import { createEmbedding, parseEmbedding } from './embeddingClient.js';

const STOPWORDS = new Set([
  'toi', 'minh', 'ban', 'la', 'bi', 'va', 'co', 'cua', 'cho', 'voi', 'nay', 'do',
  'khi', 'thi', 'mot', 'nhung', 'ma', 'sao', 'vay', 'roi', 'duoc', 'khong',
  'lam', 'the', 'nao', 'de', 'cach', 'nhu', 'kieu', 'gi', 'oi', 'ad', 'admin',
]);

const SYNONYM_GROUPS = [
  ['mat do', 'mat vat pham', 'mat inventory', 'bay do', 'rollback', 'hoan do'],
  ['nap tien', 'thanh toan', 'chuyen khoan', 'mua xu', 'nap the', 'nap card', 'nap xu', 'donate'],
  ['staff', 'helper', 'admin', 'moderator'],
  ['resource pack', 'texture', 'model', 'pack', 'respack'],
  ['su kien', 'event', 'boss', 'koth'],
  ['claim', 'xoa claim', 'unclaim', 'bao ve dat', 'trust', 'untrust', 'claim menu', 'cuoc vang'],
  ['tao dao', 'island', 'skyblock', 'is create', 'coop', 'moi vao dao'],
  ['sethome', 'home', 'rtp', 'dich chuyen', 'spawn', 'warp', 'tpa'],
  ['xac thuc', 'verify', 'lien ket', 'link discord'],
  ['mod cam', 'freecam', 'litematica', 'minimap', 'autoclick', 'xray'],
  ['tu tien', 'dot pha', 'linh khi', 'canh gioi'],
  ['khong vao duoc', 'mat ket noi', 'offline', 'connection', 'bi vang', 'crash'],
  ['cau ca', 'fishing', 'can cau'],
  ['ga', 'chicken', 'trung ga', 'o ga'],
  ['quest', 'nhiem vu'],
  ['mobcoin', 'soul'],
  ['cho dau gia', 'auction', 'ban do', 'ah'],
  ['dungeon', 'ai', 'boss dungeon'],
];

function uniqueTokens(value) {
  return [...new Set(tokenize(value).filter((token) => !STOPWORDS.has(token)))];
}

function stripQuestionFraming(normalizedText = '') {
  return String(normalizedText || '')
    .replace(/^(?:(?:ad|admin|staff|moi\s+nguoi|anh\s+em|bro|ban)\s+(?:oi\s+)?)?(?:cho\s+(?:minh|em|toi)\s+hoi\s+(?:chut\s+|ti\s+|xiu\s+|la\s+)?)?(?:lam\s+(?:sao|the\s+nao)\s+(?:de\s+)?|cach\s+(?:de\s+)?|huong\s+dan\s+(?:cach\s+)?)/, '')
    .replace(/\s+(?:nhu\s+the\s+nao|kieu\s+gi|o\s+dau|vay\s+admin|di\s+admin|vay\s+moi\s+nguoi|vay|nhi|ha|voi)$/, '')
    .trim();
}

export function expandKnowledgeQuery(query) {
  const normalized = normalizeText(query);
  const extras = [];
  for (const group of SYNONYM_GROUPS) {
    if (group.some((term) => normalized.includes(normalizeText(term)))) {
      extras.push(...group);
    }
  }
  return normalizeText([normalized, ...extras].join(' '));
}

function weightedCoverage(queryTokens, fieldTokens) {
  if (!queryTokens.length) return 0;
  const frequencies = new Map();
  for (const token of fieldTokens) frequencies.set(token, (frequencies.get(token) || 0) + 1);
  let matched = 0;
  for (const token of queryTokens) {
    const frequency = frequencies.get(token) || 0;
    if (frequency) matched += 1 + Math.min(0.2, Math.log1p(frequency) * 0.07);
  }
  return clamp(matched / queryTokens.length);
}

function cosineSimilarity(a, b) {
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

function sparseScore(query, article) {
  const originalQuery = normalizeText(query);
  const coreQuery = stripQuestionFraming(originalQuery) || originalQuery;
  const queryTokens = uniqueTokens(coreQuery);
  const effectiveQueryTokens = queryTokens.length ? queryTokens : uniqueTokens(originalQuery);

  const title = normalizeText(article.title || '');
  const coreTitle = stripQuestionFraming(title) || title;
  const summary = normalizeText(article.summary || '');
  const category = normalizeText(article.category || '');
  const aliasPhrases = Array.isArray(article.aliases)
    ? article.aliases.map((a) => normalizeText(a?.phrase || a?.normalized || '')).filter(Boolean)
    : [];
  const aliasText = aliasPhrases.join(' ');
  const keywords = normalizeText([article.keywords || '', aliasText].filter(Boolean).join(' '));
  const content = normalizeText(article.content || '');

  // Expand article fields with synonyms so paraphrases match without diluting queryTokens denominator
  const expandedTitle = expandKnowledgeQuery([title, aliasText].filter(Boolean).join(' '));
  const expandedKeywords = expandKnowledgeQuery(keywords);
  const expandedContent = expandKnowledgeQuery(content);

  let score = 0;
  const reasons = [];
  const hasAliasPhraseMatch = coreQuery.length >= 4 && aliasPhrases.some((ap) => {
    const coreAlias = stripQuestionFraming(ap) || ap;
    return ap.includes(originalQuery) || coreAlias.includes(coreQuery) || coreQuery.includes(coreAlias);
  });
  if (
    (originalQuery.length >= 4 && title.includes(originalQuery))
    || (coreQuery.length >= 4 && coreTitle.includes(coreQuery))
    || hasAliasPhraseMatch
  ) {
    score += 0.48;
    reasons.push('title_phrase');
  }
  if (
    (originalQuery.length >= 4 && keywords.includes(originalQuery))
    || (coreQuery.length >= 4 && keywords.includes(coreQuery))
  ) {
    score += 0.4;
    reasons.push('keyword_phrase');
  }

  const queryBigrams = new Set(ngrams(coreQuery, 2));
  const titleBigrams = new Set([...ngrams(title, 2), ...ngrams(coreTitle, 2)]);
  const keywordBigrams = new Set(ngrams(keywords, 2));
  let phraseHits = 0;
  for (const gram of queryBigrams) {
    if (titleBigrams.has(gram) || keywordBigrams.has(gram)) phraseHits += 1;
  }
  if (queryBigrams.size) {
    const phraseCoverage = phraseHits / queryBigrams.size;
    score += phraseCoverage * 0.18;
    if (phraseCoverage >= 0.5) reasons.push('ordered_phrases');
  }

  const titleCoverage = weightedCoverage(effectiveQueryTokens, tokenize(expandedTitle));
  const keywordCoverage = weightedCoverage(effectiveQueryTokens, tokenize(expandedKeywords));
  const summaryCoverage = weightedCoverage(effectiveQueryTokens, tokenize(summary));
  const categoryCoverage = weightedCoverage(effectiveQueryTokens, tokenize(category));
  const contentCoverage = weightedCoverage(effectiveQueryTokens, tokenize(expandedContent));

  score += titleCoverage * 0.34;
  score += keywordCoverage * 0.31;
  score += summaryCoverage * 0.17;
  score += categoryCoverage * 0.1;
  score += contentCoverage * 0.17;

  if (titleCoverage >= 0.5) reasons.push('title_tokens');
  if (keywordCoverage >= 0.5) reasons.push('keyword_tokens');
  if (contentCoverage >= 0.5) reasons.push('content_tokens');

  const helpful = Number(article.helpfulCount) || 0;
  const unhelpful = Number(article.unhelpfulCount) || 0;
  const quality = helpful + unhelpful >= 3 ? (helpful + 1) / (helpful + unhelpful + 2) : 0.5;
  score *= 0.94 + quality * 0.12;

  return { score: clamp(score), reasons };
}

export function rankKnowledgeArticles(query, articles, { queryEmbedding = null, queryEmbeddingModel = null, limit = 5, threshold = 0.2 } = {}) {
  return (Array.isArray(articles) ? articles : [])
    .filter((article) => article?.enabled !== false)
    .map((article) => {
      const sparse = sparseScore(query, article);
      const semanticRaw = queryEmbedding && (!queryEmbeddingModel || article.embeddingModel === queryEmbeddingModel) ? cosineSimilarity(queryEmbedding, parseEmbedding(article.embedding)) : 0;
      const semantic = semanticRaw > 0 ? clamp((semanticRaw - 0.12) / 0.88) : 0;
      const hasSemantic = semantic > 0;
      const score = hasSemantic
        ? clamp(sparse.score * 0.64 + semantic * 0.36)
        : sparse.score;
      return {
        ...article,
        score,
        sparseScore: sparse.score,
        semanticScore: semantic,
        matchReasons: sparse.reasons,
      };
    })
    .filter((article) => article.score >= threshold)
    .sort((a, b) => b.score - a.score || Number(b.version || 0) - Number(a.version || 0))
    .slice(0, Math.max(1, Math.min(10, Number(limit) || 5)));
}

export async function searchKnowledge(query, articles, options = {}) {
  let queryEmbedding = null;
  let embeddingError = null;
  let queryEmbeddingModel = null;
  if (options.useEmbeddings) {
    try {
      const embedding = await createEmbedding(expandKnowledgeQuery(query), {
        cache: true,
        timeoutMs: options.timeoutMs || 8000,
        retries: options.retries ?? 2,
        config: options.config || {},
      });
      queryEmbedding = embedding?.vector || null;
      queryEmbeddingModel = embedding?.model || null;
    } catch (error) {
      embeddingError = error.message;
    }
  }
  const results = rankKnowledgeArticles(query, articles, { ...options, queryEmbedding, queryEmbeddingModel });
  return { results, embeddingUsed: Boolean(queryEmbedding), embeddingError, expandedQuery: expandKnowledgeQuery(query) };
}
