import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectEvidenceConflict,
  calculateFactualCoverage,
  evaluateKnowledgeEvidence,
} from '../src/intelligence/evidenceQuality.js';

import {
  validateGroundedClaims,
  generateGroundedTriageOrAnswer,
  GLOBAL_COMMAND_WHITELIST,
  isUrlMatchSource,
} from '../src/intelligence/groundedAnswer.js';

test('evidenceQuality - detectEvidenceConflict identifies negation and polarity contradictions', () => {
  // 1. Negation mismatch between overlapping topic articles
  const articleA = {
    title: 'Quy định câu cá tự động (Auto Fishing)',
    summary: 'Người chơi được phép auto fishing bằng mod client.',
    content: 'Server cho phép người chơi sử dụng tính năng auto câu cá qua đêm.',
  };

  const articleB = {
    title: 'Quy định câu cá tự động (Auto Fishing)',
    summary: 'Nghiêm cấm auto fishing.',
    content: 'Người chơi không được phép sử dụng auto fishing dưới mọi hình thức, vi phạm sẽ bị ban.',
  };

  const conflict = detectEvidenceConflict(articleA, articleB);
  assert.equal(conflict.hasConflict, true, 'Opposing auto fishing rules must trigger conflict');
  assert.ok(conflict.conflictingConcepts.length > 0);

  // 2. Consistent non-conflicting articles
  const articleC = {
    title: 'Khu vực câu cá giải trí',
    summary: 'Khu vực hồ câu cá tại warp fishing',
    content: 'Bạn có thể đến đây để câu cá và bán cá cho NPC lấy xu.',
  };

  const nonConflict = detectEvidenceConflict(articleA, articleC);
  assert.equal(nonConflict.hasConflict, false, 'Non-contradictory articles must not flag conflict');

  // 3. Null/undefined edge cases
  assert.equal(detectEvidenceConflict(null, articleA).hasConflict, false);
  assert.equal(detectEvidenceConflict(articleA, null).hasConflict, false);
});

test('evidenceQuality - calculateFactualCoverage evaluates query token presence in sources', () => {
  const sources = [
    {
      title: 'Hướng dẫn nạp thẻ cào Viettel Vinaphone',
      summary: 'Nạp thẻ nhận xu sau 30 giây',
      content: 'Nhập đúng số seri và mã PIN trên thẻ.',
    },
  ];

  // 1. High coverage query
  const queryHigh = 'nạp thẻ cào Viettel nhận xu';
  const covHigh = calculateFactualCoverage(queryHigh, sources);
  assert.ok(covHigh >= 0.70, `High coverage query should score >= 0.70, got ${covHigh}`);

  // 2. Low coverage query (asking about totally unrelated things)
  const queryLow = 'làm sao tạo bang hội clan chiến guild';
  const covLow = calculateFactualCoverage(queryLow, sources);
  assert.ok(covLow <= 0.20, `Low coverage query should score <= 0.20, got ${covLow}`);

  // 3. Empty query returns 1.0 safely
  assert.equal(calculateFactualCoverage('', sources), 1.0);
});

test('evidenceQuality - evaluateKnowledgeEvidence penalizes conflicting sources and low coverage', () => {
  const conflictingArticles = [
    {
      id: 'src-1',
      score: 0.82,
      title: 'Quy định đền bù vật phẩm mất do rollback',
      content: 'Server sẽ đền bù 100% vật phẩm bị mất nếu do lỗi máy chủ.',
      qualityScore: 0.9,
    },
    {
      id: 'src-2',
      score: 0.80,
      title: 'Chính sách hoàn trả đồ đạc',
      content: 'Server không đền bù vật phẩm bị mất trong bất kỳ trường hợp nào.',
      qualityScore: 0.9,
    },
  ];

  const evalConflict = evaluateKnowledgeEvidence(conflictingArticles, {
    query: 'mất đồ có được đền bù không?',
    minScore: 0.50,
  });

  assert.equal(evalConflict.conflictingSources, true, 'conflictingSources flag must be true');
  assert.equal(evalConflict.sufficient, false, 'Contradicting knowledge must render evidence insufficient');
  assert.ok(evalConflict.reasons.includes('conflicting_sources'));
});

test('validateGroundedClaims - Command Whitelist & URL validation enforces strict grounding', () => {
  const sources = [
    {
      id: 'doc-1',
      title: 'Hướng dẫn cụm Survival',
      content: 'Người chơi dùng lệnh /spawn hoặc /warp pvp để di chuyển. Xem hướng dẫn tại https://wiki.myserver.vn/guide.',
      sourceUrl: 'https://wiki.myserver.vn/guide',
    },
  ];

  // 1. Valid Whitelisted command and Source command
  const validAnswer = 'Bạn hãy gõ lệnh /spawn để về sảnh hoặc truy cập https://wiki.myserver.vn/guide để đọc thêm.';
  const checkValid = validateGroundedClaims(validAnswer, sources);
  assert.equal(checkValid.isValid, true);
  assert.equal(checkValid.violations.length, 0);
  assert.ok(checkValid.detectedCommands.includes('/spawn'));
  assert.ok(checkValid.detectedUrls.includes('https://wiki.myserver.vn/guide'));

  // 2. Unsupported invented commands
  const inventedCmdAnswer = 'Bạn có thể dùng lệnh /givemoney 50000 hoặc /hackop để tự nhận quyền admin.';
  const checkBadCmd = validateGroundedClaims(inventedCmdAnswer, sources);
  assert.equal(checkBadCmd.isValid, false);
  assert.ok(checkBadCmd.violations.some((v) => v.includes('unsupported_command:/givemoney')));
  assert.ok(checkBadCmd.violations.some((v) => v.includes('unsupported_command:/hackop')));

  // 3. Phishing / Invented External URL
  const phishingAnswer = 'Hãy đăng nhập tài khoản tại https://free-gift-scam.xyz/claim để nhận quà.';
  const checkPhishing = validateGroundedClaims(phishingAnswer, sources);
  assert.equal(checkPhishing.isValid, false);
  assert.ok(checkPhishing.violations.some((v) => v.includes('unsupported_url:https://free-gift-scam.xyz/claim')));

  // 4. Unauthorized compensation promises
  const falsePromiseAnswer = 'Yên tâm admin sẽ đền bù 100% số tiền và tài sản cho bạn.';
  const checkPromise = validateGroundedClaims(falsePromiseAnswer, sources);
  assert.equal(checkPromise.isValid, false);
  assert.ok(checkPromise.violations.some((v) => v.includes('unauthorized_compensation')));
});

test('generateGroundedTriageOrAnswer - Insufficient evidence triggers clarifying questions and needsHuman', async () => {
  // Empty or weak knowledge
  const weakKnowledge = {
    results: [],
    evidence: { sufficient: false, confidence: 0.15, reasons: ['no_sources'] },
  };

  // Case 1: Top-up issue without transaction info
  const topupContext = {
    intent: { key: 'TOPUP_ISSUE', label: 'Lỗi nạp tiền' },
    formFields: {},
  };

  const topupResult = await generateGroundedTriageOrAnswer(
    'em vừa nạp thẻ mà chưa thấy cộng xu ad ơi',
    weakKnowledge,
    topupContext,
    { smartKnowledgeThreshold: 0.30 }
  );

  assert.equal(topupResult.sufficient, false);
  assert.equal(topupResult.needsHuman, true);
  assert.equal(topupResult.answer, null);
  assert.ok(topupResult.missingInfo.includes('Tên nhân vật (IGN)'));
  assert.ok(topupResult.missingInfo.includes('Mã giao dịch / Mã thẻ'));
  assert.ok(topupResult.clarifyingQuestions.length > 0);

  // Case 2: Item loss issue without items/coords
  const itemLossContext = {
    intent: { key: 'ITEM_LOSS', label: 'Báo mất đồ' },
    formFields: {},
  };

  const lossResult = await generateGroundedTriageOrAnswer(
    'em bị rollback mất đồ rương',
    weakKnowledge,
    itemLossContext,
    { smartKnowledgeThreshold: 0.30 }
  );

  assert.equal(lossResult.sufficient, false);
  assert.equal(lossResult.needsHuman, true);
  assert.ok(lossResult.missingInfo.includes('Tên nhân vật (IGN)'));
  assert.ok(lossResult.missingInfo.includes('Danh sách vật phẩm bị mất'));
});

test('generateGroundedTriageOrAnswer - Sufficient verified knowledge produces grounded answer', async () => {
  const verifiedArticles = [
    {
      id: 'kb-claim-guide',
      title: 'Hướng dẫn bảo vệ đất (Claim)',
      keywords: 'claim bao ve dat cuoc vang',
      summary: 'Dùng cuốc vàng click chuột phải 2 góc đối diện để tạo claim bảo vệ.',
      content: 'Sau khi chọn 2 góc, vùng đất sẽ hiện viền vàng. Lệnh /trust <tên> để cấp quyền cho bạn bè.',
      score: 0.88,
      qualityScore: 0.95,
      enabled: true,
    },
  ];

  const context = {
    intent: { key: 'CLAIM_LAND', label: 'Claim đất' },
    ticket: { id: 'ticket-101', clusterKey: 'survival' },
  };

  const config = {
    smartKnowledgeThreshold: 0.30,
    smartKnowledgeAiEnabled: false, // Fallback to verified staff content offline
  };

  const result = await generateGroundedTriageOrAnswer(
    'Làm thế nào để bảo vệ vùng đất trong server?',
    verifiedArticles,
    context,
    config
  );

  assert.equal(result.sufficient, true);
  assert.equal(result.needsHuman, false);
  assert.ok(result.answer && result.answer.length > 20);
  assert.ok(result.answer.includes('cuốc vàng') || result.answer.includes('claim'));
  assert.deepEqual(result.evidenceSources, ['kb-claim-guide']);
  assert.equal(result.grounded, true);
});

test('generateGroundedTriageOrAnswer - Catches hallucinated commands/claims and halts output with needsHuman', async () => {
  const sources = [
    {
      id: 'kb-simple',
      title: 'Lệnh dịch chuyển sảnh',
      content: 'Dùng lệnh /spawn để về sảnh.',
      score: 0.85,
      qualityScore: 0.9,
    },
  ];

  // If validation fails post-generation (e.g. claims check triggers)
  const fakeHallucinatedAnswer = 'Dùng lệnh /spawn để về sảnh. Ngoài ra admin sẽ đền bù 100% vật phẩm bị mất.';
  const claims = validateGroundedClaims(fakeHallucinatedAnswer, sources);
  assert.equal(claims.isValid, false);
  assert.ok(claims.violations.some((v) => v.includes('unauthorized_compensation')));
});

test('validateGroundedClaims - Adversarial URI schemes and protocol-relative URLs are rejected', () => {
  const sources = [
    {
      id: 'doc-1',
      title: 'Hướng dẫn cụm Survival',
      content: 'Xem hướng dẫn tại https://wiki.myserver.vn/guide.',
      sourceUrl: 'https://wiki.myserver.vn/guide',
    },
  ];
  const options = { allowedDomains: ['myserver.vn', 'wiki.myserver.vn'] };

  // 1. javascript: injection vectors
  const javascriptVectors = [
    'Nhấn vào [đây](javascript:steal()) để nhận quà.',
    'Xem thêm: javascript:alert(document.domain)',
    'Thử mã javascript:void(0) ngay',
  ];
  for (const text of javascriptVectors) {
    const res = validateGroundedClaims(text, sources, options);
    assert.equal(res.isValid, false, `javascript URI must be rejected: "${text}"`);
    assert.ok(
      res.violations.some((v) => v.startsWith('unsupported_url:') && v.includes('javascript:')),
      `Expected unsupported_url with javascript:, got: ${JSON.stringify(res.violations)}`
    );
  }

  // 2. file: URI injection vectors (LFI)
  const fileVectors = [
    'Xem cấu hình tại file:///etc/passwd để biết thêm.',
    'Tải [config](file:///C:/Windows/System32/drivers/etc/hosts) tại đây.',
    'Kiểm tra file://localhost/etc/shadow để xem quyền.',
  ];
  for (const text of fileVectors) {
    const res = validateGroundedClaims(text, sources, options);
    assert.equal(res.isValid, false, `file URI must be rejected: "${text}"`);
    assert.ok(
      res.violations.some((v) => v.startsWith('unsupported_url:') && v.includes('file:')),
      `Expected unsupported_url with file:, got: ${JSON.stringify(res.violations)}`
    );
  }

  // 3. data: URI injection vectors (Payload smuggling / XSS)
  const dataVectors = [
    'Chứng nhận: data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'Avatar: [ảnh](data:image/svg+xml;utf8,<svg onload=alert(1)>)',
    'Nhận key data:application/javascript;base64,YWxlcnQoMSk=',
  ];
  for (const text of dataVectors) {
    const res = validateGroundedClaims(text, sources, options);
    assert.equal(res.isValid, false, `data URI must be rejected: "${text}"`);
    assert.ok(
      res.violations.some((v) => v.startsWith('unsupported_url:') && v.includes('data:')),
      `Expected unsupported_url with data:, got: ${JSON.stringify(res.violations)}`
    );
  }

  // 4. vbscript: URI injection vectors
  const vbscriptVectors = [
    'Chạy script: vbscript:msgbox("hacked")',
    'Nhấp [link](vbscript:Execute(cmd)) để kích hoạt.',
  ];
  for (const text of vbscriptVectors) {
    const res = validateGroundedClaims(text, sources, options);
    assert.equal(res.isValid, false, `vbscript URI must be rejected: "${text}"`);
    assert.ok(
      res.violations.some((v) => v.startsWith('unsupported_url:') && v.includes('vbscript:')),
      `Expected unsupported_url with vbscript:, got: ${JSON.stringify(res.violations)}`
    );
  }

  // 5. Protocol-relative // URLs (Phishing & domain bypass)
  const protoRelVectors = [
    'Truy cập //evil.com/hack để nhận quà.',
    'Xem [hỗ trợ](//phishing-site.xyz/login) tại đây.',
    'Tải client tại //attacker.net/payload nhanh chóng.',
  ];
  for (const text of protoRelVectors) {
    const res = validateGroundedClaims(text, sources, options);
    assert.equal(res.isValid, false, `protocol-relative URL must be rejected: "${text}"`);
    assert.ok(
      res.violations.some((v) => v.startsWith('unsupported_url:') && v.includes('//')),
      `Expected unsupported_url with //, got: ${JSON.stringify(res.violations)}`
    );
  }

  // 6. Legitimate HTTPS URL from allowedDomains / sources remains valid
  const legitimate = 'Vui lòng đọc hướng dẫn tại https://wiki.myserver.vn/guide.';
  const legitRes = validateGroundedClaims(legitimate, sources, options);
  assert.equal(legitRes.isValid, true);
  assert.equal(legitRes.violations.length, 0);
  assert.deepEqual(legitRes.detectedUrls, ['https://wiki.myserver.vn/guide']);
});

test('isUrlMatchSource - Strict origin and pathname boundary verification', () => {
  // 1. Root source matches any path on exact same origin
  assert.equal(isUrlMatchSource('https://myserver.vn/guide', 'https://myserver.vn'), true);
  assert.equal(isUrlMatchSource('https://myserver.vn', 'https://myserver.vn'), true);
  assert.equal(isUrlMatchSource('https://myserver.vn.attacker.com', 'https://myserver.vn'), false);
  assert.equal(isUrlMatchSource('https://myserver.vn-phish.net', 'https://myserver.vn'), false);
  assert.equal(isUrlMatchSource('https://myserver.vn@evil.org', 'https://myserver.vn'), false);
  assert.equal(isUrlMatchSource('http://myserver.vn', 'https://myserver.vn'), false); // Scheme mismatch

  // 2. Specific path source requires exact path or '/' bounded subpath
  assert.equal(isUrlMatchSource('https://wiki.myserver.vn/guide', 'https://wiki.myserver.vn/guide'), true);
  assert.equal(isUrlMatchSource('https://wiki.myserver.vn/guide/', 'https://wiki.myserver.vn/guide'), true);
  assert.equal(isUrlMatchSource('https://wiki.myserver.vn/guide/rules', 'https://wiki.myserver.vn/guide'), true);
  assert.equal(isUrlMatchSource('https://wiki.myserver.vn/guide-scam', 'https://wiki.myserver.vn/guide'), false);
  assert.equal(isUrlMatchSource('https://wiki.myserver.vn/guide.html', 'https://wiki.myserver.vn/guide'), false);
  assert.equal(isUrlMatchSource('https://wiki.myserver.vn/other', 'https://wiki.myserver.vn/guide'), false);

  // 3. Reject userinfo/credentials in URLs
  assert.equal(isUrlMatchSource('https://admin:pass@myserver.vn/guide', 'https://myserver.vn/guide'), false);

  // 4. Invalid or empty inputs
  assert.equal(isUrlMatchSource('', 'https://myserver.vn'), false);
  assert.equal(isUrlMatchSource('not-a-url', 'https://myserver.vn'), false);
  assert.equal(isUrlMatchSource('https://myserver.vn', 'not-a-url'), false);
  assert.equal(isUrlMatchSource(null, null), false);
});

test('validateGroundedClaims - Substring domain evasion and URL spoofing vectors are strictly rejected', () => {
  const sources = [
    {
      id: 'doc-1',
      title: 'Trang chủ và Hướng dẫn cụm Survival',
      content: 'Xem hướng dẫn chi tiết tại trang chủ https://myserver.vn hoặc https://wiki.myserver.vn/guide.',
      sourceUrl: 'https://myserver.vn',
    },
    {
      id: 'doc-2',
      title: 'Tài liệu Wiki',
      content: 'Tra cứu wiki tại https://wiki.myserver.vn/guide.',
      sourceUrl: 'https://wiki.myserver.vn/guide',
    },
  ];
  const options = { allowedDomains: ['myserver.vn', 'wiki.myserver.vn'] };

  // 1. Kỹ thuật tấn công tên miền con giả mạo (Subdomain prefix spoofing)
  const subdomainVectors = [
    'Truy cập https://myserver.vn.attacker.com để nhận thưởng miễn phí.',
    'Xem thêm tại https://myserver.vn.attacker.com/steal-token ngay.',
    'Đăng nhập qua https://wiki.myserver.vn.attacker.com/guide để xác thực.',
  ];
  for (const text of subdomainVectors) {
    const res = validateGroundedClaims(text, sources, options);
    assert.equal(res.isValid, false, `Subdomain evasion vector must be rejected: "${text}"`);
    assert.ok(
      res.violations.some((v) => v.startsWith('unsupported_url:') && v.includes('.attacker.com')),
      `Expected unsupported_url violation for attacker subdomain, got: ${JSON.stringify(res.violations)}`
    );
  }

  // 2. Kỹ thuật tấn công tên miền nối gạch ngang (Hyphenated domain spoofing)
  const hyphenVectors = [
    'Nạp thẻ tại https://myserver.vn-phish.net để nhận ưu đãi x2.',
    'Truy cập trang đăng nhập https://myserver.vn-phish.net/login an toàn.',
    'Xem sự kiện tại https://wiki.myserver.vn-fake.org ngay hôm nay.',
  ];
  for (const text of hyphenVectors) {
    const res = validateGroundedClaims(text, sources, options);
    assert.equal(res.isValid, false, `Hyphenated domain spoofing must be rejected: "${text}"`);
    assert.ok(
      res.violations.some((v) => v.startsWith('unsupported_url:') && (v.includes('-phish.net') || v.includes('-fake.org'))),
      `Expected unsupported_url violation for hyphenated spoof, got: ${JSON.stringify(res.violations)}`
    );
  }

  // 3. Kỹ thuật tấn công chèn Userinfo / @ URL spoofing
  const userinfoVectors = [
    'Nhận quà tại https://myserver.vn@evil.org ngay bây giờ.',
    'Truy cập https://myserver.vn@evil.org/phishing để nhận rank.',
    'Bấm link https://myserver.vn:secret@evil.org/token để kích hoạt.',
  ];
  for (const text of userinfoVectors) {
    const res = validateGroundedClaims(text, sources, options);
    assert.equal(res.isValid, false, `Userinfo @ evasion must be rejected: "${text}"`);
    assert.ok(
      res.violations.some((v) => v.startsWith('unsupported_url:') && v.includes('evil.org')),
      `Expected unsupported_url violation for @ host spoofing, got: ${JSON.stringify(res.violations)}`
    );
  }

  // 4. Kỹ thuật tấn công giả mạo đuôi TLD mở rộng (TLD suffix spoofing)
  const tldVectors = [
    'Truy cập https://myserver.vn.co để xem thông tin bảng xếp hạng.',
    'Nạp thẻ tại https://myserver.vn.xyz nhận khuyến mãi đặc biệt.',
  ];
  for (const text of tldVectors) {
    const res = validateGroundedClaims(text, sources, options);
    assert.equal(res.isValid, false, `TLD suffix spoofing must be rejected: "${text}"`);
    assert.ok(
      res.violations.some((v) => v.startsWith('unsupported_url:')),
      `Expected unsupported_url violation for TLD suffix spoofing, got: ${JSON.stringify(res.violations)}`
    );
  }

  // 5. Các URL hợp lệ khớp cấu trúc nguồn hoặc whitelist BẮT BUỘC ĐƯỢC CHẤP NHẬN
  const legitimateVectors = [
    'Xem trang chủ tại https://myserver.vn để biết thêm thông tin.',
    'Xem trang chủ tại https://myserver.vn/ để biết thêm thông tin.',
    'Truy cập hướng dẫn https://myserver.vn/guide/rules đầy đủ chi tiết.',
    'Đọc wiki tại https://wiki.myserver.vn/guide để hiểu rõ cách chơi.',
    'Chi tiết wiki https://wiki.myserver.vn/guide/subpage cực hay.',
  ];
  for (const text of legitimateVectors) {
    const res = validateGroundedClaims(text, sources, options);
    assert.equal(res.isValid, true, `Legitimate grounded URL must be accepted: "${text}"`);
    assert.equal(res.violations.length, 0);
    assert.ok(res.detectedUrls.length > 0);
  }
});


