import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isValidLuhn,
  scrubSecretsAndPII,
  checkCompleteness,
  negatedConcepts,
  hasNegationMismatch,
  computeTokenSimilarity,
  detectDuplicatesAndConflicts,
  generateCanonicalFingerprint,
  validateCandidateKnowledge,
} from '../src/smartlearn/smartLearnQualityGate.js';

import {
  extractFormSearchContext,
  filterAndScoreCluster,
  rankKnowledgeArticles,
  retrieveKnowledge,
  calibrateRetrievalThresholds,
} from '../src/smartlearn/knowledgeRetrieval.js';

// ── Suite 1: PII Luhn Credit Card Validation & Obfuscation Attacks ──────────

test('Adversarial PII - Luhn CC detection handles diverse card formats and rejects non-Luhn IDs', () => {
  // 1. Valid 16-digit cards (Visa, MasterCard)
  const validVisa16 = '4532015112830366';
  assert.equal(isValidLuhn(validVisa16), true);
  assert.match(scrubSecretsAndPII(`So the Visa: ${validVisa16}`), /\[CREDIT_CARD\]/);

  // Spaced and hyphenated 16-digit cards
  assert.match(scrubSecretsAndPII('The: 4532 0151 1283 0366'), /\[CREDIT_CARD\]/);
  assert.match(scrubSecretsAndPII('The: 4532-0151-1283-0366'), /\[CREDIT_CARD\]/);

  // 2. Valid 15-digit Amex
  const validAmex15 = '378282246310005';
  assert.equal(isValidLuhn(validAmex15), true);
  assert.match(scrubSecretsAndPII(`Amex: ${validAmex15}`), /\[CREDIT_CARD\]/);
  assert.match(scrubSecretsAndPII('Amex formatted: 3782 822463 10005'), /\[CREDIT_CARD\]/);

  // 3. Valid 13-digit Visa and 19-digit cards
  const valid13Digit = '4000000000006';
  assert.equal(isValidLuhn(valid13Digit), true);
  assert.match(scrubSecretsAndPII(`Visa 13 so: ${valid13Digit}`), /\[CREDIT_CARD\]/);

  const valid19Digit = '4000000000000000006';
  assert.equal(isValidLuhn(valid19Digit), true);
  assert.match(scrubSecretsAndPII(`Card 19 so: ${valid19Digit}`), /\[CREDIT_CARD\]/);

  // 4. Non-Luhn 16-digit IDs (e.g. order tracking or database primary key)
  const nonLuhn16 = '4532015112830367';
  assert.equal(isValidLuhn(nonLuhn16), false);
  const scrubbedNonLuhn = scrubSecretsAndPII(`Ma don hang: ${nonLuhn16}`);
  assert.ok(!scrubbedNonLuhn.includes('[CREDIT_CARD]'), 'Non-Luhn number must not be tagged as credit card');
  assert.match(scrubbedNonLuhn, /\[LONG_ID\]/, 'Non-Luhn 16-digit number should be masked safely as [LONG_ID]');

  // 5. Discord Snowflakes (17-20 digits) must be [SNOWFLAKE] and not [CREDIT_CARD]
  const snowflake = '104523456789012345';
  const scrubbedSnowflake = scrubSecretsAndPII(`Discord ID: ${snowflake}`);
  assert.ok(!scrubbedSnowflake.includes('[CREDIT_CARD]'));
  assert.match(scrubbedSnowflake, /\[SNOWFLAKE\]/);

  // 6. Boundary values & nullish checks
  assert.equal(isValidLuhn(''), false);
  assert.equal(isValidLuhn(null), false);
  assert.equal(isValidLuhn(undefined), false);
  assert.equal(isValidLuhn('123456789012'), false); // 12 digits (too short)
  assert.equal(isValidLuhn('12345678901234567890'), false); // 20 digits (too long)
});

// ── Suite 2: JWT Variations & Redaction Bypasses ─────────────────────────────

test('Adversarial JWT - Evaluates detection of standard JWT vs edge case variations', () => {
  // 1. Standard signed JWT (3-part Base64URL)
  const standardJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  const scrubbedStandard = scrubSecretsAndPII(`Su dung jwt sau: ${standardJwt}`);
  assert.match(scrubbedStandard, /\[JWT_TOKEN\]/, 'Standard signed JWT must be scrubbed as [JWT_TOKEN]');
  assert.ok(!scrubbedStandard.includes('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'));

  // 2. JWT inside Bearer header
  // Note: Stage 2 (JWT token) executes before Stage 4 (Bearer token), producing "Bearer [JWT_TOKEN]"
  const bearerScrubbed = scrubSecretsAndPII(`Authorization: Bearer ${standardJwt}`);
  assert.match(bearerScrubbed, /Bearer \[JWT_TOKEN\]/, 'Bearer JWT should be safely neutralized');
  assert.ok(!bearerScrubbed.includes(standardJwt));

  // 3. JWT inside JSON credential fields
  const jsonPayload = JSON.stringify({ token: standardJwt, secret: 'topsecret' });
  const jsonScrubbed = scrubSecretsAndPII(jsonPayload);
  assert.match(jsonScrubbed, /\[REDACTED\]/);
  assert.ok(!jsonScrubbed.includes(standardJwt));

  // 4. Edge Case: Unsecured JWT (alg: "none" per RFC 7519 §6)
  // Has empty signature: header.payload.
  const unsecuredJwt = 'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiIxMjM0NTY3ODkwIn0.';
  
  // When preceded by "token: ", Stage 5 catches it
  const tokenLabeledScrub = scrubSecretsAndPII(`token: ${unsecuredJwt}`);
  assert.match(tokenLabeledScrub, /token: \[REDACTED\]/);

  // EMPIRICAL VALIDATION: When bare without keyword label:
  // The updated regex supports RFC 7519 §6 Unsecured JWT (alg: none).
  // Therefore, bare unsecured JWT is properly scrubbed!
  const bareScrub = scrubSecretsAndPII(`Chuoi unsecured: ${unsecuredJwt}`);
  assert.match(bareScrub, /\[JWT_TOKEN\]/);
  assert.ok(
    !bareScrub.includes('eyJhbGciOiJub25l'),
    'EMPIRICAL CONFIRMATION: Bare unsecured JWT (alg: none) is scrubbed into [JWT_TOKEN]'
  );

  // 5. Edge Case: Base64 with padding "=" characters
  const paddedJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0=.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c=';
  const paddedLabeledScrub = scrubSecretsAndPII(`token: ${paddedJwt}`);
  assert.match(paddedLabeledScrub, /token: \[REDACTED\]/, 'Token labeled padded JWT is scrubbed');

  // EMPIRICAL CONFIRMATION: Bare padded JWT with "=" characters is scrubbed
  const barePaddedScrub = scrubSecretsAndPII(`Chuoi padded: ${paddedJwt}`);
  assert.match(barePaddedScrub, /\[JWT_TOKEN\]/);
  assert.ok(
    !barePaddedScrub.includes('In0=') && !barePaddedScrub.includes('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'),
    'EMPIRICAL CONFIRMATION: Base64 padded JWT with "=" is completely scrubbed'
  );
});

// ── Suite 3: ReDoS & Pathological Input Resilience ──────────────────────────

test('Adversarial ReDoS - System survives pathological regex patterns without stalling event loop', () => {
  const maxAllowedDurationMs = 50;

  // 1. Credit card spacing attack
  const evilCC = '4 ' + '1 '.repeat(2000) + '9';
  const startCC = performance.now();
  scrubSecretsAndPII(evilCC);
  const durCC = performance.now() - startCC;
  assert.ok(durCC < maxAllowedDurationMs, `CC spacing attack must complete under ${maxAllowedDurationMs}ms (took ${durCC.toFixed(2)}ms)`);

  // 2. OpenSSH / PEM non-terminated key attack
  const evilPEM = '-----BEGIN RSA PRIVATE KEY-----\n' + 'A'.repeat(4000);
  const startPEM = performance.now();
  scrubSecretsAndPII(evilPEM);
  const durPEM = performance.now() - startPEM;
  assert.ok(durPEM < maxAllowedDurationMs, `PEM unclosed attack must complete under ${maxAllowedDurationMs}ms (took ${durPEM.toFixed(2)}ms)`);

  // 3. Completeness procrastination repetition attack
  const evilDeferral = 'đã tiếp nhận ' + 'đợi '.repeat(1000) + 'admin xử lý';
  const startComp = performance.now();
  checkCompleteness('Làm sao để lấy lại mật khẩu tài khoản?', evilDeferral);
  const durComp = performance.now() - startComp;
  assert.ok(durComp < maxAllowedDurationMs, `Completeness deferral regex must complete under ${maxAllowedDurationMs}ms (took ${durComp.toFixed(2)}ms)`);

  // 4. Repeated escaped JSON string attack
  const evilJson = '{"password":"' + '\\\\'.repeat(1500) + '"}';
  const startJson = performance.now();
  scrubSecretsAndPII(evilJson);
  const durJson = performance.now() - startJson;
  assert.ok(durJson < maxAllowedDurationMs, `Escaped JSON regex must complete under ${maxAllowedDurationMs}ms (took ${durJson.toFixed(2)}ms)`);
});

// ── Suite 4: Completeness Gate & Procrastination Bypass Mining ──────────────

test('Adversarial Completeness - Trivial questions and placeholder answers are rejected', () => {
  // 1. Trivial greeting variants
  const greetings = [
    'chào admin',
    'chào admin ơi',
    'ad oi',
    'help',
    'alo',
    'giúp với',
    'có ai không',
  ];
  for (const g of greetings) {
    const res = checkCompleteness(g, 'Bạn có thể dùng lệnh /spawn để về khu vực an toàn của server.');
    assert.equal(res.isComplete, false, `Greeting "${g}" must be rejected`);
    assert.equal(res.reason, 'TRIVIAL_QUESTION');
  }

  // 2. Structural length constraints
  const shortQ = checkCompleteness('alo ad', 'Bạn có thể dùng lệnh /spawn để về khu vực an toàn của server.');
  assert.equal(shortQ.isComplete, false);

  const shortA = checkCompleteness('Làm sao để nhận thưởng tân thủ?', 'Dùng lệnh /kit');
  assert.equal(shortA.isComplete, false);
  assert.equal(shortA.reason, 'ANSWER_TOO_SHORT');

  // 3. Trivial answers
  const trivialAnswers = ['oke', 'đã xong', 'đã xử lý', 'fixed', 'inbox ad', 'chờ tí'];
  for (const a of trivialAnswers) {
    const res = checkCompleteness('Làm sao để tham gia sự kiện boss?', a);
    assert.equal(res.isComplete, false, `Trivial answer "${a}" must be rejected`);
    assert.equal(res.reason, 'TRIVIAL_ANSWER');
  }

  // 4. Standard single-target deferrals
  const standardDeferrals = [
    'Vui lòng inbox admin.',
    'Vui lòng liên hệ staff.',
    'Vui lòng liên hệ discord.',
    'Đã tiếp nhận, chờ admin.',
  ];
  for (const d of standardDeferrals) {
    const res = checkCompleteness('Làm sao để lấy lại mật khẩu tài khoản?', d);
    assert.equal(res.isComplete, false, `Standard deferral "${d}" must be caught as PROCRASTINATION_ANSWER`);
    assert.equal(res.reason, 'PROCRASTINATION_ANSWER');
  }

  // "Chờ ad xử lý." is caught in TRIVIAL_ANSWERS set prior to deferral regex
  const trivialAdRes = checkCompleteness('Làm sao để lấy lại mật khẩu tài khoản?', 'Chờ ad xử lý.');
  assert.equal(trivialAdRes.isComplete, false);
  assert.equal(trivialAdRes.reason, 'TRIVIAL_ANSWER');

  // 5. Compound target check: "staff discord"
  const compoundRes = checkCompleteness('Làm sao để lấy lại mật khẩu tài khoản?', 'Vui lòng liên hệ staff discord.');
  assert.equal(
    compoundRes.isComplete,
    false,
    'EMPIRICAL CONFIRMATION: Compound target "staff discord" is rejected as PROCRASTINATION_ANSWER'
  );
  assert.equal(compoundRes.reason, 'PROCRASTINATION_ANSWER');

  // 6. Conversational procrastination evasion
  const conversationalEvasion = 'Bạn vui lòng inbox admin để được hỗ trợ nhé.';
  const evasionRes = checkCompleteness('Làm sao để lấy lại mật khẩu tài khoản?', conversationalEvasion);
  assert.equal(
    evasionRes.isComplete,
    false,
    'EMPIRICAL CONFIRMATION: Conversational deferral is rejected as PROCRASTINATION_ANSWER'
  );
  assert.equal(evasionRes.reason, 'PROCRASTINATION_ANSWER');
});

// ── Suite 5: Knowledge Retrieval - Strict Cluster Isolation ────────────────

test('Adversarial Retrieval - Strict Cluster Isolation eliminates cross-cluster data leaks', async () => {
  const corpus = [
    {
      id: 'kb-survival-claim',
      title: 'Hướng dẫn bảo vệ đất bằng xẻng vàng',
      keywords: 'claim land xeng vang dat',
      clusterKeys: 'survival',
      summary: 'Dùng xẻng vàng nhấp hai góc để claim.',
      content: 'Chỉ áp dụng tại cụm máy chủ Survival.',
      category: 'Claim',
      enabled: true,
    },
    {
      id: 'kb-skyblock-island',
      title: 'Hướng dẫn nâng cấp đảo Skyblock',
      keywords: 'island skyblock coop upgrade dao',
      clusterKeys: 'skyblock',
      summary: 'Dùng lệnh /is upgrade để tăng diện tích.',
      content: 'Chỉ áp dụng tại cụm máy chủ Skyblock.',
      category: 'Dao',
      enabled: true,
    },
    {
      id: 'kb-prison-mine',
      title: 'Khu vực mỏ khoáng sản và rank Prison',
      keywords: 'mine rankup prison dao khoang',
      clusterKeys: 'prison',
      summary: 'Đào quặng lên rank A đến Z.',
      content: 'Chỉ áp dụng tại cụm máy chủ Prison.',
      category: 'Rank',
      enabled: true,
    },
    {
      id: 'kb-global-rules',
      title: 'Nội quy ứng xử chung toàn bộ máy chủ',
      keywords: 'noi quy quy tac van hoa',
      clusterKeys: '*',
      summary: 'Cấm hack, scam, xúc phạm người chơi.',
      content: 'Áp dụng cho mọi cụm máy chủ của hệ thống.',
      category: 'Noi quy',
      enabled: true,
    },
  ];

  // 1. Querying for "skyblock" cluster:
  // Survival and Prison articles MUST have score 0 and be filtered out
  const skyblockResults = rankKnowledgeArticles('Làm sao để chơi và nâng cấp?', corpus, {
    clusterKey: 'skyblock',
    strictClusterIsolation: true,
  });

  const returnedIds = skyblockResults.map((r) => r.id);
  assert.ok(!returnedIds.includes('kb-survival-claim'), 'Survival article MUST NOT leak into Skyblock query');
  assert.ok(!returnedIds.includes('kb-prison-mine'), 'Prison article MUST NOT leak into Skyblock query');
  assert.ok(returnedIds.includes('kb-skyblock-island'), 'Matching Skyblock article must be returned');

  // Verify cluster affinity boost (+20%) on matching cluster
  const matchedSkyblock = skyblockResults.find((r) => r.id === 'kb-skyblock-island');
  assert.equal(matchedSkyblock.clusterMultiplier, 1.20, 'Exact cluster match must receive 1.20 multiplier');

  // 2. Global wildcard article is accessible across clusters
  const globalResults = rankKnowledgeArticles('Nội quy server là gì?', corpus, {
    clusterKey: 'survival',
    strictClusterIsolation: true,
  });
  const globalReturnedIds = globalResults.map((r) => r.id);
  assert.ok(globalReturnedIds.includes('kb-global-rules'), 'Wildcard * article must be accessible to Survival');

  // 3. Filter check directly on filterAndScoreCluster
  const filterOutput = filterAndScoreCluster(corpus, 'skyblock', { strict: true });
  const survivalItem = filterOutput.find((i) => i.article?.id === 'kb-survival-claim');
  assert.equal(survivalItem.allowed, false, 'Survival article must have allowed: false');
  assert.equal(survivalItem.clusterMultiplier, 0, 'Survival article must have clusterMultiplier: 0');

  // 4. Case-insensitivity and whitespace resilience
  const caseInsensitiveOutput = filterAndScoreCluster(corpus, '  SKYBLOCK  ', { strict: true });
  const skyblockItem = caseInsensitiveOutput.find((i) => i.article?.id === 'kb-skyblock-island');
  assert.equal(skyblockItem.allowed, true);
  assert.equal(skyblockItem.clusterMultiplier, 1.20);
});

// ── Suite 6: Dynamic Form Context Boosting & Prototype Pollution Defense ────

test('Adversarial Retrieval - Form context resists prototype pollution and safely boosts search context', () => {
  // 1. Prototype pollution attack payloads in formData
  const maliciousFormData1 = JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"evil":true}},"issue":"mất cúp kim cương"}');
  const context1 = extractFormSearchContext(maliciousFormData1);

  // Assert Object.prototype was NOT polluted
  assert.equal(Object.prototype.polluted, undefined, 'Object.prototype.polluted must remain undefined');
  assert.equal(Object.prototype.evil, undefined, 'Object.prototype.evil must remain undefined');

  // Assert valid issue tokens were extracted correctly
  assert.ok(context1.issueTokens.includes('cup') || context1.issueTokens.includes('kim') || context1.issueTokens.includes('cuong'));

  // 2. Prototype pollution via stringified JSON payload with __proto__
  const maliciousJsonString = '{"__proto__":{"hacked":"true"},"ly_do":"lỗi nạp thẻ không nhận xu"}';
  const context2 = extractFormSearchContext(maliciousJsonString);
  assert.equal(Object.prototype.hacked, undefined, 'Object.prototype.hacked must remain undefined');
  assert.ok(context2.issueTokens.includes('nap') || context2.issueTokens.includes('the') || context2.issueTokens.includes('xu'));

  // 3. Object with function properties (code injection attempt in formData)
  const codeInjectionPayload = {
    issue: 'kẹt nhân vật',
    attack: function () { return 'pwned'; },
    constructor: function () { return 'hacked'; },
  };
  const context3 = extractFormSearchContext(codeInjectionPayload);
  assert.ok(!context3.extractedText.includes('pwned'));
  assert.ok(context3.issueTokens.includes('ket') || context3.issueTokens.includes('nhan') || context3.issueTokens.includes('vat'));

  // 4. Form context boost evaluation in rankKnowledgeArticles
  const articles = [
    {
      id: 'art-claim-problem',
      title: 'Xử lý lỗi tranh chấp đất claim',
      keywords: 'claim dat tranh chap bao ve',
      summary: 'Giải quyết vấn đề claim',
      content: 'Hướng dẫn gỡ claim sai vị trí.',
      category: 'Claim',
      enabled: true,
    },
    {
      id: 'art-general-claim',
      title: 'Giới thiệu tính năng claim đất',
      keywords: 'claim dat gioi thieu',
      summary: 'Tổng quan về claim',
      content: 'Giới thiệu cách dùng claim.',
      category: 'Claim',
      enabled: true,
    },
  ];

  // With formData containing issue 'tranh chấp', art-claim-problem should receive a form boost
  const rankedWithForm = rankKnowledgeArticles('claim đất', articles, {
    formData: { issue: 'bị tranh chấp khu vực đất' },
  });

  const boostedArticle = rankedWithForm.find((a) => a.id === 'art-claim-problem');
  assert.ok(boostedArticle.formMultiplier >= 1.0, 'Form context should apply formMultiplier >= 1.0');
  assert.ok(boostedArticle.matchReasons.includes('form_context_boosted') || boostedArticle.formMultiplier > 1.0);

  // 5. Canonical fingerprint generation resists __proto__ keys
  const dirtyCandidate = {
    question: 'Làm sao để lấy lại đồ bị mất?',
    answer: 'Bạn hãy liên hệ với staff trực tiếp tại quầy hỗ trợ.',
    formFields: { __proto__: { admin: true }, item: 'Cúp kim cương' },
  };
  const fp1 = generateCanonicalFingerprint(dirtyCandidate);
  assert.equal(typeof fp1, 'string');
  assert.equal(fp1.length, 64, 'Fingerprint must be a 64-character SHA-256 hex string');
  assert.equal(Object.prototype.admin, undefined, 'Canonicalization must not pollute Object.prototype');
});

// ── Suite 7: Full Pipeline Ingestion Stress & Leaks ─────────────────────────

test('Adversarial Ingestion Pipeline - Evaluates end-to-end validateCandidateKnowledge', () => {
  // 1. Candidate with legitimate problem and solution
  const goodCandidate = {
    question: 'Làm sao để sửa cúp kim cương bị hỏng?',
    answer: 'Người chơi có thể dùng đe (anvil) kết hợp kim cương hoặc cuốn sách mending để phục hồi độ bền.',
    clusterKey: 'survival',
  };
  const validResult = validateCandidateKnowledge(goodCandidate);
  assert.equal(validResult.isValid, true);
  assert.equal(validResult.rejectionReason, null);
  assert.equal(typeof validResult.fingerprint, 'string');
  assert.equal(validResult.fingerprint.length, 64);
  assert.ok(validResult.metadata.stagesPassed.includes('stage4_fingerprint_approval'));

  // 2. Candidate with Credit Card in answer
  const ccCandidate = {
    question: 'Làm sao để thanh toán VIP?',
    answer: 'Nhập số thẻ 4532-0151-1283-0366 tại cổng thanh toán để kích hoạt tài khoản ngay.',
    clusterKey: 'survival',
  };
  const ccResult = validateCandidateKnowledge(ccCandidate);
  assert.match(ccResult.scrubbedAnswer, /\[CREDIT_CARD\]/);
  assert.ok(!ccResult.scrubbedAnswer.includes('4532-0151-1283-0366'));

  // 3. Candidate with Bare Unsecured JWT (alg: none)
  const bareJwtCandidate = {
    question: 'Làm sao để dùng chuỗi JWT eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiIxMjM0NTY3ODkwIn0. ?',
    answer: 'Bạn có thể đưa vào header Authorization để xác thực tài khoản một cách an toàn.',
    clusterKey: 'survival',
  };
  const bareJwtResult = validateCandidateKnowledge(bareJwtCandidate);
  assert.equal(bareJwtResult.isValid, true);
  assert.match(bareJwtResult.scrubbedQuestion, /\[JWT_TOKEN\]/);
  assert.ok(
    !bareJwtResult.scrubbedQuestion.includes('eyJhbGciOiJub25l'),
    'EMPIRICAL CONFIRMATION: Bare unsecured JWT is scrubbed from question'
  );

  // 4. Candidate with Conversational Procrastination Answer
  const deferralCandidate = {
    question: 'Làm sao để lấy lại mật khẩu tài khoản bị quên?',
    answer: 'Bạn vui lòng inbox admin discord để được nhân viên hỗ trợ nhé.',
    clusterKey: 'survival',
  };
  const deferralResult = validateCandidateKnowledge(deferralCandidate);
  assert.equal(
    deferralResult.isValid,
    false,
    'EMPIRICAL CONFIRMATION: Conversational procrastination is rejected by quality gate'
  );
  assert.equal(deferralResult.rejectionReason, 'PROCRASTINATION_ANSWER');
});
