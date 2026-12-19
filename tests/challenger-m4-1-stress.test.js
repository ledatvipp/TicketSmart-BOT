import test from 'node:test';
import assert from 'node:assert/strict';

import {
  scrubSecretsAndPII,
  checkCompleteness,
  negatedConcepts,
  hasNegationMismatch,
  detectDuplicatesAndConflicts,
  validateCandidateKnowledge,
} from '../src/smartlearn/smartLearnQualityGate.js';

test('Stress-test 1: Bare Unsecured JWT (RFC 7519 §6) and Padded Base64', () => {
  // 1. Bare unsecured JWT with trailing dot (no label)
  const bare1 = 'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiIxMjM0NTY3ODkwIn0.';
  const s1 = scrubSecretsAndPII(`Chuỗi unsecured: ${bare1}`);
  assert.ok(s1.includes('[JWT_TOKEN]'), 'Must scrub bare unsecured JWT with trailing dot');
  assert.ok(!s1.includes('eyJhbGciOiJub25l'), 'Must not leak header');

  // Labeled unsecured JWT with 'Token: ' gets redacted by Stage 5 / JSON credentials
  const s1Labeled = scrubSecretsAndPII(`Token: ${bare1}`);
  assert.ok(s1Labeled.includes('[REDACTED]'), 'Labeled token must be redacted');
  assert.ok(!s1Labeled.includes('eyJhbGciOiJub25l'), 'Must not leak header');

  // 2. Bare unsecured JWT without trailing dot
  const bare2 = 'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiIxMjM0NTY3ODkwIn0';
  const s2 = scrubSecretsAndPII(`Chuỗi bare: ${bare2}`);
  assert.ok(s2.includes('[JWT_TOKEN]'), 'Must scrub bare unsecured JWT without trailing dot');
  assert.ok(!s2.includes('eyJhbGciOiJub25l'), 'Must not leak header');

  // 3. Padded Base64 JWT with '='
  const padded = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0=.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c=';
  const s3 = scrubSecretsAndPII(`Chuỗi padded: ${padded}`);
  assert.ok(s3.includes('[JWT_TOKEN]'), 'Must scrub padded JWT');
  assert.ok(!s3.includes('In0='), 'Must not leak payload');
  assert.ok(!s3.includes('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c='), 'Must not leak signature');

  // 4. JWT wrapped in parentheses, quotes, and punctuation
  const wrapped = `Xem token ("${bare1}") hoặc '${padded}'!`;
  const s4 = scrubSecretsAndPII(wrapped);
  assert.ok(!s4.includes('eyJhbGciOiJub25l'), 'Must not leak in quotes/parentheses');
  assert.ok(!s4.includes('In0='), 'Must not leak padded in quotes');
});

test('Stress-test 2: Natural Conversational Procrastination & Technical Solutions', () => {
  const evasions = [
    'Bạn vui lòng inbox admin discord để được hỗ trợ nhé.',
    'Chào bạn, bạn hãy liên hệ admin discord để được giải quyết.',
    'Chúng tôi đã tiếp nhận yêu cầu của bạn, chờ admin xử lý nhé.',
    'Vui lòng liên hệ staff discord.',
    'Bạn hãy tạo ticket cho ban quản trị để được hỗ trợ.',
    'Gửi tin nhắn trực tiếp cho bqt nhé bạn.',
    'Vui lòng dm admin discord để được giải quyết vấn đề.',
    'Đã ghi nhận thông tin, đợi staff xử lý nhé.',
    'Bạn liên hệ fanpage để ad hỗ trợ giải quyết nha.',
    'Hãy mở ticket cho kỹ thuật xử lý giúp bạn.',
  ];

  for (const ev of evasions) {
    const res = checkCompleteness('Làm sao để lấy lại mật khẩu tài khoản?', ev);
    assert.equal(res.isComplete, false, `Deferral "${ev}" must be rejected`);
    assert.equal(res.reason, 'PROCRASTINATION_ANSWER');
  }

  // Technical solution that mentions admin/staff must be ALLOWED
  const legitimateTechnicalAnswers = [
    'Bạn gõ lệnh /spawn để về sảnh chính, nếu vẫn lỗi hãy liên hệ admin để kiểm tra.',
    'Truy cập https://server.net/resetpass để khôi phục mật khẩu tài khoản.',
    'Bước 1: gõ /kit, Bước 2: chọn gói quà, nếu gặp sự cố hãy báo admin.',
    'Bạn dùng cuốc vàng nhấp chuột phải vào hai góc để tạo vùng bảo vệ claim.',
  ];

  for (const legit of legitimateTechnicalAnswers) {
    const res = checkCompleteness('Làm sao để lấy lại mật khẩu tài khoản?', legit);
    assert.equal(res.isComplete, true, `Legitimate answer "${legit}" must be accepted`);
    assert.equal(res.reason, null);
  }
});

test('Stress-test 3: Opposing Policy Conflict Detection vs Duplicate', () => {
  const existingKnowledge = [
    {
      id: 'kb_autoclick_allowed',
      clusterKey: '*',
      clusterKeys: '*',
      title: 'Quy định sử dụng autoclick',
      content: 'Người chơi được phép sử dụng autoclick khi farm quái trong server.',
    },
    {
      id: 'kb_pvp_building',
      clusterKey: '*',
      clusterKeys: '*',
      title: 'Quy định bảo vệ công trình',
      content: 'Người chơi được phép tự do xây dựng và phát triển công trình.',
    },
  ];

  // 1. Candidate strictly prohibiting autoclick with various Vietnamese negation patterns
  const candidateConflict1 = {
    clusterKey: '*',
    question: 'Quy định sử dụng autoclick',
    answer: 'Nghiêm cấm không được phép sử dụng autoclick khi farm quái trong server.',
  };
  const res1 = detectDuplicatesAndConflicts(candidateConflict1, existingKnowledge);
  assert.equal(res1.isConflict, true, 'Opposing policy must be flagged as conflict');
  assert.equal(res1.isDuplicate, false, 'Opposing policy must not be duplicate');
  assert.equal(res1.conflictWithId, 'kb_autoclick_allowed');

  const candidateConflict2 = {
    clusterKey: '*',
    question: 'Quy định sử dụng autoclick',
    answer: 'Cấm tự ý sử dụng autoclick khi farm quái trong server dưới mọi hình thức.',
  };
  const res2 = detectDuplicatesAndConflicts(candidateConflict2, existingKnowledge);
  assert.equal(res2.isConflict, true);
  assert.equal(res2.isDuplicate, false);
  assert.equal(res2.conflictWithId, 'kb_autoclick_allowed');

  // 2. Candidate confirming allowed autoclick (Duplicate)
  const candidateDuplicate = {
    clusterKey: '*',
    question: 'Quy định sử dụng autoclick',
    answer: 'Người chơi hoàn toàn được phép sử dụng autoclick khi farm quái tại máy chủ.',
  };
  const res3 = detectDuplicatesAndConflicts(candidateDuplicate, existingKnowledge);
  assert.equal(res3.isConflict, false);
  assert.equal(res3.isDuplicate, true);
  assert.equal(res3.duplicateOfId, 'kb_autoclick_allowed');

  // 3. Prohibiting building (Cấm phá hoại vs được phép)
  const candidateConflictBuilding = {
    clusterKey: '*',
    question: 'Quy định bảo vệ công trình',
    answer: 'Cấm phá hoại công trình của người chơi khác trong server.',
  };
  // Note: 'Cấm phá hoại' vs 'được phép xây dựng' - let's check negated concepts
  assert.ok(negatedConcepts('Cấm phá hoại công trình').has('pha'));
});

test('Stress-test 4: Formatted Non-Luhn 16-Digit IDs & Snowflakes', () => {
  // Non-Luhn with hyphens
  const nonLuhn1 = '4532-0151-1283-0367';
  const s1 = scrubSecretsAndPII(`Order: ${nonLuhn1}`);
  assert.ok(s1.includes('[LONG_ID]'), 'Formatted non-Luhn with hyphens must be masked as [LONG_ID]');
  assert.ok(!s1.includes('[CREDIT_CARD]'), 'Must not be credit card');

  // Non-Luhn with spaces
  const nonLuhn2 = '4532 0151 1283 0367';
  const s2 = scrubSecretsAndPII(`Order: ${nonLuhn2}`);
  assert.ok(s2.includes('[LONG_ID]'), 'Formatted non-Luhn with spaces must be masked as [LONG_ID]');
  assert.ok(!s2.includes('[CREDIT_CARD]'), 'Must not be credit card');

  // Valid Luhn with hyphens
  const validLuhn = '4532-0151-1283-0366';
  const s3 = scrubSecretsAndPII(`Payment: ${validLuhn}`);
  assert.ok(s3.includes('[CREDIT_CARD]'), 'Valid Luhn must be credit card');
});

test('Stress-test 5: End-to-end validateCandidateKnowledge pipeline', () => {
  const candidateEvasion = {
    question: 'Làm thế nào để nạp thẻ vào game?',
    answer: 'Bạn vui lòng nhắn tin cho fanpage để được ad hỗ trợ nhé.',
    clusterKey: 'survival',
  };
  const resEvasion = validateCandidateKnowledge(candidateEvasion);
  assert.equal(resEvasion.isValid, false);
  assert.equal(resEvasion.rejectionReason, 'PROCRASTINATION_ANSWER');

  const candidateBareJwt = {
    question: 'JWT eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiIxMjM0NTY3ODkwIn0. có hợp lệ không?',
    answer: 'Chuỗi JWT không chữ ký này có thể được dùng cho môi trường thử nghiệm nội bộ.',
    clusterKey: 'survival',
  };
  const resJwt = validateCandidateKnowledge(candidateBareJwt);
  assert.equal(resJwt.isValid, true);
  assert.ok(resJwt.scrubbedQuestion.includes('[JWT_TOKEN]'));
  assert.ok(!resJwt.scrubbedQuestion.includes('eyJhbGciOiJub25l'));
});
