import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCorpusStats,
  calculateLaplaceIDF,
  calculateBM25Score,
  extractFormSearchContext,
  filterAndScoreCluster,
  cosineSimilarity,
  rankKnowledgeArticles,
  calibrateRetrievalThresholds,
  retrieveKnowledge,
  expandKnowledgeQuery,
} from '../src/smartlearn/knowledgeRetrieval.js';

test('BM25F Multi-field scoring and Laplace IDF prioritize high-weight fields and rare tokens', () => {
  const articles = [
    {
      id: 'art-title-match',
      title: 'Lệnh hồi sinh spawn khu vực sảnh',
      keywords: 'hub sanh lobby',
      summary: 'Khu vực an toàn',
      category: 'Lenh',
      content: 'Người chơi dùng lệnh để về sảnh.',
    },
    {
      id: 'art-content-only',
      title: 'Khu vực chợ đen',
      keywords: 'blackmarket shop buon ban',
      summary: 'Giao thương',
      category: 'Kinh te',
      content: 'Tại đây bạn có thể dịch chuyển về spawn nếu mua vé.',
    },
    {
      id: 'art-common-filler',
      title: 'Quy tắc ứng xử và văn hóa',
      keywords: 'noi quy van hoa',
      summary: 'Không nói tục chửi bậy',
      category: 'Noi quy',
      content: 'Người chơi tham gia server cần tôn trọng nhau.',
    },
  ];

  const stats = buildCorpusStats(articles);
  assert.equal(stats.N, 3);
  assert.ok(stats.avgFieldLength.title > 0);

  // 1. Rare token receives higher Laplace IDF than common token
  const idfRare = calculateLaplaceIDF('spawn', stats);
  const idfCommon = calculateLaplaceIDF('nguoi', stats); // appears in multiple docs
  assert.ok(idfRare >= idfCommon, `Rare term IDF (${idfRare}) should be >= common term IDF (${idfCommon})`);

  // 2. Querying "spawn" should give art-title-match a much higher score than art-content-only
  // because Title weight is 3.0 vs Content weight 1.0
  const scoreTitle = calculateBM25Score(['spawn'], articles[0], stats, 'spawn');
  const scoreContent = calculateBM25Score(['spawn'], articles[1], stats, 'spawn');

  assert.ok(
    scoreTitle.rawBM25 > scoreContent.rawBM25 * 1.5,
    `Title match score (${scoreTitle.rawBM25}) should greatly exceed content match score (${scoreContent.rawBM25})`
  );

  // 3. Stopwords do not inflate score
  const scoreStopwordsOnly = calculateBM25Score(['va', 'cua', 'cho'], articles[0], stats, 'va cua cho');
  assert.equal(scoreStopwordsOnly.rawBM25, 0, 'Stopwords must yield 0 BM25 score');
});

test('Exact phrase bonus and n-gram bonuses award additional relevance', () => {
  const articles = [
    {
      id: 'art-exact',
      title: 'Cách nạp thẻ điện thoại qua cổng Viettel',
      keywords: 'nap the cao viettel card',
      summary: 'Hướng dẫn nạp thẻ cào',
      category: 'Thanh toan',
      content: 'Nhập đúng số seri và mã thẻ nạp.',
    },
    {
      id: 'art-partial',
      title: 'Các cổng thanh toán thẻ điện thoại',
      keywords: 'nap the vina mobi viettel',
      summary: 'Danh sách các thẻ hỗ trợ',
      category: 'Thanh toan',
      content: 'Cổng Viettel đang bảo trì lúc này.',
    },
  ];

  const stats = buildCorpusStats(articles);
  const exactQuery = 'nạp thẻ điện thoại';
  const queryTokens = ['nap', 'the', 'dien', 'thoai'];

  const scoreExact = calculateBM25Score(queryTokens, articles[0], stats, exactQuery);
  const scorePartial = calculateBM25Score(queryTokens, articles[1], stats, exactQuery);

  assert.ok(scoreExact.matchReasons.includes('title_phrase'), 'Exact title phrase must award title_phrase match reason');
  assert.ok(scoreExact.rawBM25 > scorePartial.rawBM25, 'Exact phrase in title must score higher');
});

test('Strict Cluster Isolation strictly filters mismatched clusters and grants affinity boost', () => {
  const articles = [
    { id: 'sb-1', clusterKeys: 'skyblock', title: 'Tạo đảo Skyblock', content: 'Lệnh /is create' },
    { id: 'sv-1', clusterKeys: 'survival', title: 'Claim đất Survival', content: 'Cuốc vàng để claim' },
    { id: 'global-1', clusterKeys: '*', title: 'Quy định Server chung', content: 'Cấm hack cheat' },
    { id: 'multi-1', clusterKeys: 'survival, prisons', title: 'Khai khoáng mỏ', content: 'Lệnh /warp mine' },
  ];

  // Case 1: Target cluster = 'skyblock'
  const filterSB = filterAndScoreCluster(articles, 'skyblock', { strict: true });
  const mapSB = new Map(filterSB.map((item) => [item.article.id, item]));

  assert.equal(mapSB.get('sb-1').allowed, true);
  assert.equal(mapSB.get('sb-1').clusterMultiplier, 1.20, 'Exact cluster match gets +20% affinity boost');

  assert.equal(mapSB.get('global-1').allowed, true);
  assert.equal(mapSB.get('global-1').clusterMultiplier, 1.00, 'Wildcard article allowed at 1.0 multiplier');

  assert.equal(mapSB.get('sv-1').allowed, false, 'Survival article must NOT be allowed in Skyblock');
  assert.equal(mapSB.get('sv-1').clusterMultiplier, 0);

  assert.equal(mapSB.get('multi-1').allowed, false, 'Survival/Prisons article must NOT be allowed in Skyblock');
  assert.equal(mapSB.get('multi-1').clusterMultiplier, 0);

  // Case 2: Target cluster = null (Global search)
  const filterGlobal = filterAndScoreCluster(articles, null);
  for (const item of filterGlobal) {
    assert.equal(item.allowed, true);
    assert.equal(item.clusterMultiplier, 1.0);
  }
});

test('Dynamic Form Context Boosting extracts problem tokens while ignoring metadata/PII and prototypes', () => {
  const formData = {
    // Problem fields
    issue: 'mất đồ khi chuyển cụm server',
    details: 'văng cúp kim cương và áo giáp netherite',
    // Categorical fields
    server: 'survival-1',
    // Ignored metadata / PII fields
    ign: 'Steve_2026',
    tx_hash: 'TX992818274192841',
    password: 'supersecretpass',
    // Prototype pollution attempts
    __proto__: { admin: true },
    constructor: 'malicious',
  };

  const optionFields = [{ id: 'issue', label: 'Vấn đề' }];
  const extracted = extractFormSearchContext(formData, optionFields);

  // 1. Problem tokens should be extracted
  assert.ok(extracted.issueTokens.includes('mat'), 'Should extract problem token "mat"');
  assert.ok(extracted.issueTokens.includes('kim'), 'Should extract problem token "kim"');
  assert.ok(extracted.issueTokens.includes('cuong'), 'Should extract problem token "cuong"');

  // 2. Metadata / PII must be excluded
  assert.ok(!extracted.issueTokens.includes('steve_2026'), 'IGN must not be in issueTokens');
  assert.ok(!extracted.issueTokens.includes('tx992818274192841'), 'Transaction hash must not be in issueTokens');
  assert.ok(!extracted.issueTokens.includes('supersecretpass'), 'Password must not be in issueTokens');

  // 3. Category match
  assert.ok(extracted.categoryMatches.includes('survival 1'));
});

test('rankKnowledgeArticles applies form context boost and cluster isolation', () => {
  const articles = [
    {
      id: 'kb-item-loss',
      clusterKey: 'survival',
      title: 'Quy trình xử lý mất đồ tại cụm Survival',
      keywords: 'mat do cup kim cuong giap rollback',
      summary: 'Hỗ trợ tra soát log và hoàn trả nếu do lỗi hệ thống',
      category: 'Sự cố',
      content: 'Staff sẽ kiểm tra log rương và inventory của bạn.',
      enabled: true,
    },
    {
      id: 'kb-skyblock-loss',
      clusterKey: 'skyblock',
      title: 'Mất đồ tại Skyblock',
      keywords: 'mat do roi vao hu vo void',
      summary: 'Không hoàn đồ rơi void',
      category: 'Sự cố',
      content: 'Đồ rơi vào void không thể hoàn lại.',
      enabled: true,
    },
    {
      id: 'kb-survival-general',
      clusterKey: 'survival',
      title: 'Hướng dẫn tham gia cụm Survival',
      keywords: 'tan thu huong dan',
      summary: 'Bắt đầu sinh tồn',
      category: 'Huong dan',
      content: 'Điểm xuất phát cho người mới.',
      enabled: true,
    },
  ];

  const query = 'bị mất đồ cúp kim cương';
  const formData = {
    issue: 'mất cúp kim cương khi chuyển cổng',
    ign: 'ProPlayer',
  };

  const results = rankKnowledgeArticles(query, articles, {
    clusterKey: 'survival',
    strictClusterIsolation: true,
    formData,
  });

  // Skyblock article must be strictly excluded
  assert.ok(!results.some((r) => r.id === 'kb-skyblock-loss'), 'Skyblock article must be isolated away');

  // kb-item-loss should be #1 with high score, cluster boost and form boost
  assert.equal(results[0].id, 'kb-item-loss');
  assert.ok(results[0].score >= 0.70, `Score should be strong, got ${results[0].score}`);
  assert.ok(results[0].clusterMultiplier > 1.0, 'Should have cluster affinity boost');
  assert.ok(results[0].formMultiplier > 1.0, 'Should have form context boost');
  assert.ok(results[0].matchReasons.includes('form_context_boosted'));
  assert.ok(results[0].matchReasons.includes('cluster_affinity_boost'));
});

test('Vector Cosine Similarity calculates exact geometry and clamps safely', () => {
  const v1 = [1, 0, 0];
  const v2 = [1, 0, 0];
  const v3 = [0, 1, 0];
  const v4 = [-1, 0, 0];

  assert.equal(cosineSimilarity(v1, v2), 1.0, 'Parallel vectors should have cosine = 1.0');
  assert.equal(cosineSimilarity(v1, v3), 0.0, 'Orthogonal vectors should have cosine = 0.0');
  assert.equal(cosineSimilarity(v1, v4), -1.0, 'Opposite vectors should have cosine = -1.0');

  // Non-array or mismatched dimensions
  assert.equal(cosineSimilarity(null, v2), 0);
  assert.equal(cosineSimilarity([1, 2], [1, 2, 3]), 0);
});

test('Hybrid Fusion combines vector and BM25, and gracefully falls back to pure BM25 when offline', () => {
  const articles = [
    {
      id: 'art-hybrid',
      clusterKey: '*',
      title: 'Cách nạp xu qua ngân hàng',
      keywords: 'chuyen khoan atm ngan hang qr',
      summary: 'Quét mã QR để chuyển khoản',
      category: 'Nap xu',
      content: 'Hệ thống tự động cộng xu trong 60 giây.',
      embedding: JSON.stringify([0.8, 0.6, 0.0]),
      embeddingModel: 'text-embedding-3-small',
      enabled: true,
    },
  ];

  // 1. Online: with query embedding -> Hybrid score
  const queryEmbedding = [0.8, 0.6, 0.0]; // Exact match with article embedding
  const resultsOnline = rankKnowledgeArticles('nạp ngân hàng', articles, {
    queryEmbedding,
    queryEmbeddingModel: 'text-embedding-3-small',
  });

  assert.ok(resultsOnline.length > 0);
  assert.ok(resultsOnline[0].semanticScore > 0, 'Should have computed semantic score');
  assert.ok(resultsOnline[0].matchReasons.includes('dense_vector_matched'));

  // 2. Offline: queryEmbedding is null -> Graceful fallback to pure BM25 without error
  const resultsOffline = rankKnowledgeArticles('nạp ngân hàng', articles, {
    queryEmbedding: null,
  });

  assert.ok(resultsOffline.length > 0);
  assert.equal(resultsOffline[0].semanticScore, 0, 'Offline mode semanticScore must be 0');
  assert.ok(resultsOffline[0].bm25Score > 0, 'Offline mode uses BM25 score');
  assert.ok(!resultsOffline[0].matchReasons.includes('dense_vector_matched'));
});

test('calibrateRetrievalThresholds detects ambiguity and weak sources', () => {
  // 1. Weak source below threshold
  const weakArticles = [{ id: 'weak-1', score: 0.18, confidenceFloor: 0.3 }];
  const weakRes = calibrateRetrievalThresholds(weakArticles, { threshold: 0.35 });
  assert.equal(weakRes.sufficient, false);
  assert.ok(weakRes.reasons.includes('weak_top_source'));

  // 2. Ambiguity: Close scores with conflicting/different categories
  const ambiguousArticles = [
    { id: 'amb-1', score: 0.72, category: 'Nạp thẻ' },
    { id: 'amb-2', score: 0.70, category: 'Luật máy chủ' }, // Diff category, gap = 0.02 < minTopGap 0.04
  ];
  const ambRes = calibrateRetrievalThresholds(ambiguousArticles, { threshold: 0.30, minTopGap: 0.04 });
  assert.equal(ambRes.ambiguousSources, true);
  assert.equal(ambRes.sufficient, false);
  assert.ok(ambRes.reasons.includes('ambiguous_competing_sources'));

  // 3. Clear unambiguous grounded source
  const clearArticles = [
    { id: 'clear-1', score: 0.85, category: 'Nạp thẻ' },
    { id: 'clear-2', score: 0.45, category: 'Nạp thẻ' }, // Large gap = 0.40
  ];
  const clearRes = calibrateRetrievalThresholds(clearArticles, { threshold: 0.30, minTopGap: 0.04 });
  assert.equal(clearRes.ambiguousSources, false);
  assert.equal(clearRes.sufficient, true);
  assert.ok(clearRes.reasons.includes('grounded'));
});

test('retrieveKnowledge top-level entry point returns results, evidence, and complete metadata', async () => {
  const articles = [
    {
      id: 'kb-spawn',
      clusterKey: 'survival',
      title: 'Lệnh dịch chuyển sảnh spawn',
      keywords: 'spawn lobby sanh hub',
      summary: 'Về sảnh chính an toàn',
      category: 'Lenh',
      content: 'Gõ lệnh /spawn để về sảnh.',
      enabled: true,
    },
  ];

  const response = await retrieveKnowledge('làm sao về spawn?', articles, {
    clusterKey: 'survival',
    threshold: 0.3,
  });

  assert.ok(Array.isArray(response.results));
  assert.equal(response.results.length, 1);
  assert.equal(response.results[0].id, 'kb-spawn');
  assert.ok(response.evidence);
  assert.equal(response.evidence.sufficient, true);
  assert.equal(response.metadata.clusterApplied, 'survival');
  assert.equal(response.metadata.totalEvaluated, 1);
});
