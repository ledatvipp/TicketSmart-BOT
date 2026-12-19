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
  isCasualOrBanterQuestion,
  isCasualOrBanterAnswer,
  canonicalizeVietnameseQuestion,
  polishVietnameseAnswer,
  generateVietnameseQuestionAliases,
  extractTechnicalKeywords,
} from '../src/smartlearn/smartLearnQualityGate.js';

test('Stage 1 - isValidLuhn accurately verifies Luhn checksums and card lengths', () => {
  // Standard valid credit card test numbers
  assert.equal(isValidLuhn('4532015112830366'), true, 'Valid 16-digit card should pass Luhn');
  assert.equal(isValidLuhn('4532-0151-1283-0366'), true, 'Formatted card with hyphens should pass');
  assert.equal(isValidLuhn('4532 0151 1283 0366'), true, 'Formatted card with spaces should pass');

  // Invalid card numbers
  assert.equal(isValidLuhn('4532015112830367'), false, 'Corrupted checksum digit must fail Luhn');
  assert.equal(isValidLuhn('123456789012'), false, 'Under 13 digits must fail');
  assert.equal(isValidLuhn('12345678901234567890'), false, 'Over 19 digits must fail');
  assert.equal(isValidLuhn(''), false, 'Empty string must fail');
  assert.equal(isValidLuhn(null), false, 'Null must fail safely');
});

test('Stage 1 - scrubSecretsAndPII scrubs credentials, keys, PII, and validates cards with Luhn', () => {
  // 1. Credit card vs harmless 16-digit number
  const validCard = '4532015112830366';
  const invalidCard = '4532015112830367'; // fails Luhn
  const scrubbedCard = scrubSecretsAndPII(`Số thẻ của tôi là ${validCard}`);
  assert.match(scrubbedCard, /\[CREDIT_CARD\]/, 'Valid credit card must be redacted as [CREDIT_CARD]');

  const scrubbedLongId = scrubSecretsAndPII(`Mã hoá đơn 16 số: ${invalidCard}`);
  assert.match(scrubbedLongId, /\[LONG_ID\]/, 'Harmless 16-digit non-Luhn number should be redacted as [LONG_ID]');

  const scrubbedHyphenLongId = scrubSecretsAndPII('Mã hoá đơn 16 số: 4532-0151-1283-0367');
  assert.match(scrubbedHyphenLongId, /\[LONG_ID\]/, 'Formatted 16-digit non-Luhn with hyphens must be redacted as [LONG_ID]');

  const scrubbedSpaceLongId = scrubSecretsAndPII('Mã hoá đơn 16 số: 4532 0151 1283 0367');
  assert.match(scrubbedSpaceLongId, /\[LONG_ID\]/, 'Formatted 16-digit non-Luhn with spaces must be redacted as [LONG_ID]');

  // 2. JWT Token
  const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  const scrubbedJwt = scrubSecretsAndPII(`Bearer token là ${jwt}`);
  assert.match(scrubbedJwt, /\[JWT_TOKEN\]/, 'JWT token should be redacted as [JWT_TOKEN]');

  // 3. OpenSSH & PEM Private Key
  const sshKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGxHkZ4782Fm99uD44L10kLm34522434444555543321 user@host';
  const scrubbedSSH = scrubSecretsAndPII(`Key của server: ${sshKey}`);
  assert.match(scrubbedSSH, /\[SSH_KEY\]/, 'SSH public/private key string should be redacted as [SSH_KEY]');

  const pemKey = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0Y3...\n-----END RSA PRIVATE KEY-----';
  const scrubbedPem = scrubSecretsAndPII(`Private cert:\n${pemKey}`);
  assert.match(scrubbedPem, /\[PRIVATE_KEY\]/, 'PEM format private key must be redacted as [PRIVATE_KEY]');

  // 4. Cloud & API keys
  const scrubbedAkia = scrubSecretsAndPII(`AWS key: ${'AKIA'}IOSFODNN7EXAMPLE`);
  assert.match(scrubbedAkia, /\[API_KEY\]/);

  const scrubbedOpenRouter = scrubSecretsAndPII(`Key sk-or-${'v1-'}abcdef0123456789abcdef0123456789abcdef0123456789`);
  assert.match(scrubbedOpenRouter, /\[API_KEY\]/);

  // 5. Passwords & Passphrases
  const scrubbedPass = scrubSecretsAndPII('mật khẩu: mySecretPass123! and password=superSecure99');
  assert.ok(!scrubbedPass.includes('mySecretPass123!'));
  assert.ok(!scrubbedPass.includes('superSecure99'));

  // 6. Standalone OTP
  const scrubbedOtp = scrubSecretsAndPII('mã xác nhận: 849201 để đăng nhập');
  assert.match(scrubbedOtp, /\[OTP\]/);

  // 7. Discord Snowflakes
  const scrubbedSnowflake = scrubSecretsAndPII('Staff ID là 104523456789012345 và ping <@104523456789012345>');
  assert.match(scrubbedSnowflake, /\[SNOWFLAKE\]/);
  assert.match(scrubbedSnowflake, /@user/);

  // 8. Contact PII
  const scrubbedContact = scrubSecretsAndPII('Email test@example.com, IP 192.168.1.100, SĐT 0912345678');
  assert.match(scrubbedContact, /\[EMAIL\]/);
  assert.match(scrubbedContact, /\[IP\]/);
  assert.match(scrubbedContact, /\[PHONE\]/);

  // 9. JSON Credentials
  const rawJson = JSON.stringify({ token: 'secret-token-12345', password: 'mypassword', status: 'active' });
  const scrubbedJson = scrubSecretsAndPII(rawJson);
  assert.ok(!scrubbedJson.includes('secret-token-12345'));
  assert.ok(!scrubbedJson.includes('mypassword'));
  assert.match(scrubbedJson, /\[REDACTED\]/);
});

test('Stage 2 - checkCompleteness validates length, question intent, and rejects trivial/procrastination content', () => {
  // Question too short
  const qTooShort = checkCompleteness('bị lỗi', 'Bạn có thể dùng lệnh /spawn để về khu vực sảnh chính server.');
  assert.equal(qTooShort.isComplete, false);
  assert.equal(qTooShort.reason, 'QUESTION_TOO_SHORT');

  // Trivial greetings as question
  const qGreeting = checkCompleteness('chào admin ơi', 'Bạn có thể dùng lệnh /spawn để về khu vực sảnh chính server.');
  assert.equal(qGreeting.isComplete, false);
  assert.equal(qGreeting.reason, 'TRIVIAL_QUESTION');

  // Not a problem or question
  const qStatement = checkCompleteness('hôm nay trời đẹp quá', 'Bạn có thể dùng lệnh /spawn để về khu vực sảnh chính server.');
  assert.equal(qStatement.isComplete, false);
  assert.equal(qStatement.reason, 'NOT_A_PROBLEM_OR_QUESTION');

  // Valid questions
  const qValidWithMark = checkCompleteness('Làm thế nào để tạo đảo trên cụm Skyblock?', 'Bạn gõ lệnh /is create sau đó chọn mẫu đảo bạn muốn bắt đầu sinh tồn.');
  assert.equal(qValidValid(qValidWithMark), true);

  const qValidWithKeyword = checkCompleteness('Hướng dẫn nạp thẻ vào máy chủ', 'Bạn truy cập web napthe.server.net và nhập đúng mã serial và mã thẻ.');
  assert.equal(qValidValid(qValidWithKeyword), true);

  function qValidValid(res) {
    return res.isComplete === true && res.reason === null;
  }

  // Answer too short
  const aTooShort = checkCompleteness('Làm sao để nhận kit tân thủ?', 'gõ /kit');
  assert.equal(aTooShort.isComplete, false);
  assert.equal(aTooShort.reason, 'ANSWER_TOO_SHORT');

  // Trivial answer
  const aTrivial = checkCompleteness('Lỗi mất đồ khi chuyển server?', 'đã xử lý xong');
  assert.equal(aTrivial.isComplete, false);
  assert.equal(aTrivial.reason, 'TRIVIAL_ANSWER');

  // Procrastination / deferral answers
  const aDeferral1 = checkCompleteness('Lỗi kẹt tài khoản khi đăng nhập?', 'Vui lòng inbox admin');
  assert.equal(aDeferral1.isComplete, false);
  assert.equal(aDeferral1.reason, 'PROCRASTINATION_ANSWER');

  const aDeferral2 = checkCompleteness('Bị mất cúp kim cương khi đào đá?', 'Đã ghi nhận chờ admin');
  assert.equal(aDeferral2.isComplete, false);
  assert.equal(aDeferral2.reason, 'PROCRASTINATION_ANSWER');

  // Full valid Q&A
  const validQA = checkCompleteness(
    'Làm thế nào để bảo vệ khu vực đất của mình?',
    'Bạn hãy cầm một cây cuốc vàng, click chuột phải vào góc thứ nhất rồi click chuột phải vào góc thứ hai để tạo vùng claim.'
  );
  assert.equal(validQA.isComplete, true);
  assert.equal(validQA.reason, null);
});

test('Stage 3 - hasNegationMismatch and negatedConcepts detect contradicting statements', () => {
  const statementPositive = 'Bạn được phép giao dịch vật phẩm bằng tiền ingame giữa các người chơi.';
  const statementNegative = 'Nghiêm cấm không được phép giao dịch vật phẩm giữa các người chơi bằng tiền.';

  const negPos = negatedConcepts(statementPositive);
  const negNeg = negatedConcepts(statementNegative);
  assert.ok(negNeg.size > 0, 'Negative statement should extract negated concepts');

  const mismatch = hasNegationMismatch(statementPositive, statementNegative);
  assert.equal(mismatch, true, 'Opposing statements must trigger hasNegationMismatch = true');

  const agreePositive = 'Người chơi có thể trao đổi mua bán đồ đạc với nhau trong server.';
  assert.equal(hasNegationMismatch(statementPositive, agreePositive), false, 'Consistent statements must not mismatch');

  const agreeNegative = 'Cấm mua bán vật phẩm bằng tiền mặt.';
  assert.equal(hasNegationMismatch(statementNegative, agreeNegative), false, 'Both negative statements must not mismatch');

  // Negated concepts with 2-character words and consecutive negators
  assert.ok(negatedConcepts('Không được phép sử dụng lệnh này').has('dung'));
  assert.ok(negatedConcepts('Cấm tự ý phá hoại công trình').has('pha'));
  assert.ok(negatedConcepts('Không được đi vào khu vực spawn').has('vao'));
  assert.ok(negatedConcepts('Không được mở rương của người khác').has('ruong'));
  assert.ok(negatedConcepts('Nghiêm cấm không được phép sử dụng autoclick khi farm quái trong server.').has('dung'));
});

test('Stage 3 - computeTokenSimilarity computes robust lexical similarity', () => {
  const textA = 'Làm sao để tạo vùng bảo vệ đất trong cụm sinh tồn?';
  const textB = 'Làm thế nào để tạo claim bảo vệ đất cụm sinh tồn?';
  const textC = 'Hướng dẫn thanh toán chuyển khoản nạp coin máy chủ';

  const simHigh = computeTokenSimilarity(textA, textB);
  assert.ok(simHigh >= 0.65, `Similar questions should have high similarity, got ${simHigh}`);

  const simLow = computeTokenSimilarity(textA, textC);
  assert.ok(simLow < 0.30, `Different topic questions should have low similarity, got ${simLow}`);

  assert.equal(computeTokenSimilarity(textA, textA), 1.0, 'Identical text must return 1.0');
});

test('Stage 3 - detectDuplicatesAndConflicts isolates clusters and flags duplicates vs contradictions', () => {
  const existingArticles = [
    {
      id: 'kb_skyblock_claim',
      clusterKey: 'skyblock',
      clusterKeys: 'skyblock',
      title: 'Làm sao để bảo vệ đảo skyblock?',
      content: 'Bạn gõ lệnh /is lock hoặc /is team để thêm thành viên tin cậy vào đảo.',
    },
    {
      id: 'kb_trade_policy',
      clusterKey: '*',
      clusterKeys: '*',
      title: 'Quy định giao dịch vật phẩm',
      content: 'Người chơi được phép tự do giao dịch vật phẩm trong chợ đấu giá /ah.',
    },
  ];

  // 1. Exact Duplicate in same topic
  const candidateDuplicate = {
    clusterKey: '*',
    question: 'Quy định giao dịch vật phẩm',
    answer: 'Người chơi được phép tự do mua bán giao dịch đồ trong chợ đấu giá /ah.',
  };
  const dupResult = detectDuplicatesAndConflicts(candidateDuplicate, existingArticles);
  assert.equal(dupResult.isDuplicate, true);
  assert.equal(dupResult.duplicateOfId, 'kb_trade_policy');

  // 2. Direct Negation / Contradiction in same topic
  const candidateConflict = {
    clusterKey: '*',
    question: 'Quy định giao dịch vật phẩm',
    answer: 'Nghiêm cấm không được phép giao dịch vật phẩm trong chợ đấu giá /ah dưới mọi hình thức.',
  };
  const conflictResult = detectDuplicatesAndConflicts(candidateConflict, existingArticles);
  assert.equal(conflictResult.isConflict, true);
  assert.equal(conflictResult.hasNegationMismatch, true);
  assert.equal(conflictResult.conflictWithId, 'kb_trade_policy');

  // 3. Cluster Isolation: Same question on different cluster should NOT conflict
  const candidateSurvivalClaim = {
    clusterKey: 'survival', // Different cluster from kb_skyblock_claim
    question: 'Làm sao để bảo vệ đảo skyblock?',
    answer: 'Tại cụm survival không có đảo skyblock, hãy dùng cuốc vàng để claim đất.',
  };
  const clusterIsolatedResult = detectDuplicatesAndConflicts(candidateSurvivalClaim, existingArticles);
  assert.equal(clusterIsolatedResult.isConflict, false);
  assert.equal(clusterIsolatedResult.isDuplicate, false);

  // 4. Opposing policies with 2-character prefix verb ("sử dụng" vs "không được phép sử dụng")
  const autoclickExisting = [{
    id: 'kb_autoclick',
    clusterKey: '*',
    title: 'Làm sao để dùng autoclick khi chơi?',
    content: 'Người chơi được phép sử dụng autoclick khi farm quái trong server.',
  }];
  const autoclickCandidate = {
    clusterKey: '*',
    question: 'Làm sao để dùng autoclick khi chơi game?',
    answer: 'Nghiêm cấm không được phép sử dụng autoclick khi farm quái trong server.',
  };
  const autoclickRes = detectDuplicatesAndConflicts(autoclickCandidate, autoclickExisting);
  assert.equal(autoclickRes.isConflict, true, 'Opposing policy must be flagged as conflict');
  assert.equal(autoclickRes.isDuplicate, false, 'Opposing policy must NOT be flagged as duplicate');
  assert.equal(autoclickRes.hasNegationMismatch, true);
  assert.equal(autoclickRes.conflictWithId, 'kb_autoclick');
});

test('Stage 4 - generateCanonicalFingerprint produces deterministic SHA-256 independent of key order', () => {
  const payload1 = {
    question: 'Làm sao để nạp tiền?',
    answer: 'Bạn vào trang napthe.server.net để nạp.',
    clusterKey: 'SURVIVAL',
    optionId: 'opt-101',
    formFields: { ign: 'player1', amount: 50000 },
  };

  const payload2 = {
    answer: 'Bạn vào trang napthe.server.net để nạp.',
    question: 'Làm sao để nạp tiền?',
    clusterKey: 'survival',
    optionId: 'opt-101',
    formFields: { amount: 50000, ign: 'player1' }, // Reversed keys in formFields
  };

  const fp1 = generateCanonicalFingerprint(payload1);
  const fp2 = generateCanonicalFingerprint(payload2);
  assert.equal(fp1.length, 64, 'Fingerprint must be 64-char SHA-256');
  assert.equal(fp1, fp2, 'Canonical fingerprint must be identical regardless of property ordering');
});

test('Unified Pipeline - validateCandidateKnowledge integrates all 4 stages correctly', () => {
  const existingArticles = [
    {
      id: 'kb_001',
      clusterKey: 'survival',
      title: 'Làm thế nào để đổi mật khẩu tài khoản?',
      content: 'Bạn gõ lệnh /changepassword <matkhaucu> <matkhaumoi> khi đang trong game.',
    },
  ];

  // 1. Valid Candidate
  const validCandidate = {
    question: 'Làm sao để chuyển tiền cho người chơi khác?',
    answer: 'Bạn có thể dùng lệnh /pay <tên_người_chơi> <số_tiền> để chuyển xu ingame.',
    clusterKey: 'survival',
    optionId: 'support-general',
  };
  const validRes = validateCandidateKnowledge(validCandidate, existingArticles);
  assert.equal(validRes.isValid, true);
  assert.equal(validRes.rejectionReason, null);
  assert.equal(validRes.fingerprint.length, 64);
  assert.deepEqual(validRes.metadata.stagesPassed, [
    'stage1_scrubbing',
    'stage2_completeness',
    'stage3_dedupe_conflict',
    'stage4_fingerprint_approval',
  ]);

  // 2. Candidate with PII: Scrubbed and still approved if valid after scrubbing
  const candidateWithPII = {
    question: 'Làm thế nào để kích hoạt rank cho email test@minecraft.vn và thẻ 4532015112830366?',
    answer: 'Rank sẽ tự động kích hoạt sau khi nạp thẻ thành công trong vòng 5 phút.',
    clusterKey: 'survival',
  };
  const piiRes = validateCandidateKnowledge(candidateWithPII, existingArticles);
  assert.equal(piiRes.isValid, true);
  assert.match(piiRes.scrubbedQuestion, /\[EMAIL\]/);
  assert.match(piiRes.scrubbedQuestion, /\[CREDIT_CARD\]/);

  // 3. Rejected due to incompleteness
  const incompleteCandidate = {
    question: 'bị lỗi',
    answer: 'gõ /spawn',
    clusterKey: 'survival',
  };
  const incRes = validateCandidateKnowledge(incompleteCandidate, existingArticles);
  assert.equal(incRes.isValid, false);
  assert.equal(incRes.rejectionReason, 'QUESTION_TOO_SHORT');

  // 4. Rejected due to conflict
  const conflictingCandidate = {
    question: 'Làm thế nào để đổi mật khẩu tài khoản?',
    answer: 'Máy chủ không cho phép đổi mật khẩu bằng lệnh /changepassword, hãy liên hệ admin.',
    clusterKey: 'survival',
  };
  const confRes = validateCandidateKnowledge(conflictingCandidate, existingArticles);
  assert.equal(confRes.isValid, false);
  assert.equal(confRes.rejectionReason, 'CONFLICTED');
  assert.equal(confRes.conflictWithId, 'kb_001');
  assert.equal(confRes.metadata.recommendedRiskLevel, 'ADMIN_REQUIRED');
});

test('Stage 5 - Banter filter, SkyBotNet-style question canonicalization, alias generation, and multi-message conversation learning', async () => {
  // 1. Banter & Trade/Recruitment & Bot-apology filtering
  assert.equal(isCasualOrBanterQuestion('Làm sao để sky đc 100mem đi ad'), true);
  assert.equal(isCasualOrBanterQuestion('Ai mua cúp netherite không'), true);
  assert.equal(isCasualOrBanterQuestion('Tuyển mem vào đảo skyblock chăm onl'), true);
  assert.equal(isCasualOrBanterAnswer('Bro rủ cả lớp vô chơi đi'), true);
  assert.equal(isCasualOrBanterAnswer('Mình chưa đủ thông tin để trả lời chắc chắn. Staff sẽ kiểm tra yêu cầu của bạn.'), true);

  // 2. Question Canonicalization & Answer Polishing
  assert.equal(
    canonicalizeVietnameseQuestion('ad ơi cho em hỏi cách xóa claim trong game với ạ'),
    'Làm thế nào để xóa claim trong game?',
  );
  assert.equal(
    canonicalizeVietnameseQuestion('làm sao để claim đất thế anh em'),
    'Làm thế nào để claim đất?',
  );
  assert.equal(
    polishVietnameseAnswer('/unclaim'),
    'Bạn có thể sử dụng lệnh /unclaim trong game nhé.',
  );
  assert.equal(
    polishVietnameseAnswer('dùng /unclaim'),
    'Bạn hãy dùng /unclaim trong game nhé.',
  );

  // 3. Automatic Paraphrase Alias & Technical Keyword Generation
  const aliases = generateVietnameseQuestionAliases(
    'Làm thế nào để xóa claim trong game?',
    'Xoá thì /claim xong xoá cái đó thôi hoặc /unclaim',
  );
  assert.ok(aliases.includes('Làm sao để xóa claim?'));
  assert.ok(aliases.includes('Cách xóa claim'));
  assert.ok(aliases.includes('xóa claim như thế nào?'));
  assert.ok(aliases.some((alias) => alias.includes('/claim') || alias.includes('/unclaim')));

  const techKeywords = extractTechnicalKeywords(
    'Làm thế nào để xóa claim trong game?',
    'Xoá thì /claim xong xoá cái đó thôi hoặc /unclaim',
  );
  assert.ok(techKeywords.includes('claim'));
  assert.ok(techKeywords.includes('unclaim'));
});


test('Stage 6 - computeQuestionMergeSimilarity gộp câu hỏi đồng ý nghĩa và tách biệt các lệnh khác nhau', async () => {
  const { computeQuestionMergeSimilarity } = await import('../src/smartlearn/smartLearnService.js');

  const sameIntentScore = computeQuestionMergeSimilarity(
    'ad ơi cho hỏi cách xóa claim sao v',
    'Làm thế nào để xóa claim trong game?',
  );
  assert.ok(sameIntentScore >= 0.72, `Expected similar Vietnamese phrasing score >= 0.72, got ${sameIntentScore}`);

  const differentCommandScore = computeQuestionMergeSimilarity(
    'Làm thế nào để dùng /rtp trong survival?',
    'Làm thế nào để dùng /sethome trong survival?',
  );
  assert.ok(differentCommandScore < 0.72, `Expected different commands (/rtp vs /sethome) score < 0.72, got ${differentCommandScore}`);
});
