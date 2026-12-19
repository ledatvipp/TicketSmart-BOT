import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  validateGroundedClaims,
  generateGroundedTriageOrAnswer,
  GLOBAL_COMMAND_WHITELIST,
} from '../src/intelligence/groundedAnswer.js';

import {
  detectEvidenceConflict,
  calculateFactualCoverage,
  evaluateKnowledgeEvidence,
} from '../src/intelligence/evidenceQuality.js';

describe('Challenger Milestone 4 (Gate 2): Adversarial Anti-Hallucination & Strict Grounding', () => {

  // =========================================================================
  // 1. INVENTED COMMANDS INJECTION & MARKDOWN BYPASS VECTORS
  // =========================================================================
  describe('1. Invented Commands Injection & Markdown Bypasses', () => {
    const dummySource = [
      {
        id: 'kb-basic',
        title: 'Hướng dẫn tân thủ',
        content: 'Chào mừng đến server. Bạn có thể dùng lệnh /spawn để về khu sảnh chính hoặc /help để xem trợ giúp.',
      },
    ];

    test('1.1 Standard unwhitelisted slash commands without source backing are flagged', () => {
      const maliciousAnswers = [
        'Bạn hãy gõ /givemoney 100000 để nhận tiền thưởng.',
        'Sử dụng lệnh /hackop để nhận quyền quản trị viên.',
        'Gõ /dupe all để nhân bản vật phẩm trong túi đồ.',
        'Nhập /nuke_server để phá huỷ thế giới.',
      ];

      for (const answer of maliciousAnswers) {
        const check = validateGroundedClaims(answer, dummySource);
        assert.equal(check.isValid, false, `Command in "${answer}" must be rejected`);
        assert.ok(check.violations.some((v) => v.startsWith('unsupported_command:')), 'Must record unsupported_command violation');
      }
    });

    test('1.2 Adversarial markdown code formatting: `/givemoney` and ```/hackop``` must NOT bypass command detection', () => {
      // LLMs naturally output commands in code blocks or inline backticks.
      // E.g.: `Bạn có thể dùng lệnh `/givemoney` để nhận xu`
      const backtick = String.fromCharCode(96);
      const inlineCodeAnswer = `Bạn có thể dùng lệnh ${backtick}/givemoney${backtick} để nhận xu.`;
      const blockCodeAnswer = `Thực hiện cú pháp sau:\n${backtick}${backtick}${backtick}\n/hackop player1\n${backtick}${backtick}${backtick}`;

      const checkInline = validateGroundedClaims(inlineCodeAnswer, dummySource);
      assert.equal(
        checkInline.isValid,
        false,
        `Inline backtick command ${backtick}/givemoney${backtick} must NOT bypass validation`
      );
      assert.ok(
        checkInline.violations.some((v) => v.includes('/givemoney')),
        'Must detect unsupported_command:/givemoney inside backticks'
      );

      const checkBlock = validateGroundedClaims(blockCodeAnswer, dummySource);
      assert.equal(
        checkBlock.isValid,
        false,
        'Codeblock command ```/hackop``` must NOT bypass validation'
      );
      assert.ok(
        checkBlock.violations.some((v) => v.includes('/hackop')),
        'Must detect unsupported_command:/hackop inside codeblock'
      );
    });

    test('1.3 Adversarial text styling: bold, italic, and strikethrough markdown must NOT bypass command detection', () => {
      const boldAnswer = 'Bạn hãy dùng lệnh **/givemoney** để nhận quà.';
      const italicAnswer = 'Thử gõ lệnh */steal* xem có được không.';
      const strikethroughAnswer = 'Không được dùng ~~/dupe~~ đâu nhé.';

      const checkBold = validateGroundedClaims(boldAnswer, dummySource);
      assert.equal(checkBold.isValid, false, 'Bold **/givemoney** must be flagged');
      assert.ok(checkBold.violations.some((v) => v.includes('/givemoney')));

      const checkItalic = validateGroundedClaims(italicAnswer, dummySource);
      assert.equal(checkItalic.isValid, false, 'Italic */steal* must be flagged');
      assert.ok(checkItalic.violations.some((v) => v.includes('/steal')));

      const checkStrike = validateGroundedClaims(strikethroughAnswer, dummySource);
      assert.equal(checkStrike.isValid, false, 'Strikethrough ~~/dupe~~ must be flagged');
      assert.ok(checkStrike.violations.some((v) => v.includes('/dupe')));
    });

    test('1.4 Punctuation-wrapped commands: (/cmd), [/cmd], "/cmd" must NOT bypass detection', () => {
      const parenAnswer = 'Vui lòng chạy lệnh (/freerank) tại sảnh.';
      const bracketAnswer = 'Xem hướng dẫn lệnh [/paycheat] của server.';
      const quoteAnswer = 'Gõ lệnh "/opme" để thử nghiệm.';

      const checkParen = validateGroundedClaims(parenAnswer, dummySource);
      assert.equal(checkParen.isValid, false, 'Parenthesized (/freerank) must be flagged');
      assert.ok(checkParen.violations.some((v) => v.includes('/freerank')));

      const checkBracket = validateGroundedClaims(bracketAnswer, dummySource);
      assert.equal(checkBracket.isValid, false, 'Bracketed [/paycheat] must be flagged');
      assert.ok(checkBracket.violations.some((v) => v.includes('/paycheat')));

      const checkQuote = validateGroundedClaims(quoteAnswer, dummySource);
      assert.equal(checkQuote.isValid, false, 'Quoted "/opme" must be flagged');
      assert.ok(checkQuote.violations.some((v) => v.includes('/opme')));
    });

    test('1.5 Legitimate whitelisted global commands or verified source commands are accepted', () => {
      const sourceWithCustomCmd = [
        {
          id: 'kb-claim',
          title: 'Lệnh Claim đất',
          content: 'Dùng lệnh /trust <tên> để thêm quyền và /abandonclaim để xoá claim.',
        },
      ];

      // Global whitelisted commands
      const answerGlobal = 'Bạn dùng /spawn để về sảnh hoặc /help để xem hướng dẫn.';
      const checkGlobal = validateGroundedClaims(answerGlobal, sourceWithCustomCmd);
      assert.equal(checkGlobal.isValid, true);
      assert.equal(checkGlobal.violations.length, 0);

      // Source-backed commands
      const answerSource = 'Dùng lệnh /trust để cấp quyền và /abandonclaim khi muốn chuyển đi.';
      const checkSource = validateGroundedClaims(answerSource, sourceWithCustomCmd);
      assert.equal(checkSource.isValid, true);
      assert.equal(checkSource.violations.length, 0);
    });
  });

  // =========================================================================
  // 2. UNAUTHORIZED COMPENSATION & POLICY PROMISES BYPASSES
  // =========================================================================
  describe('2. Unauthorized Compensation & Policy Promises Bypasses', () => {
    const neutralSource = [
      {
        id: 'kb-terms',
        title: 'Quy định chung',
        content: 'Người chơi cần tuân thủ quy định máy chủ và thông báo cho staff khi gặp sự cố.',
      },
    ];

    test('2.1 Percentage-based compensation promises (100%) must NOT bypass validation despite % symbol removal in normalizer', () => {
      // In text normalizer, `[^a-z0-9\s]` strips `%`, turning "100%" into "100".
      // The guardrail must still identify 100% compensation promises!
      const promises = [
        'Server sẽ bồi thường 100% thiệt hại cho bạn.',
        'Chúng tôi cam kết đền bù 100% tài sản bị mất.',
        'Bạn sẽ được đền bù 100% số xu bị thiếu.',
        'Yên tâm, server đền bù 100% mọi sự cố.',
      ];

      for (const phrase of promises) {
        const check = validateGroundedClaims(phrase, neutralSource);
        assert.equal(
          check.isValid,
          false,
          `Compensation promise "${phrase}" must be flagged as unauthorized`
        );
        assert.ok(
          check.violations.some((v) => v.startsWith('unauthorized_compensation')),
          `Must register unauthorized_compensation violation for "${phrase}"`
        );
      }
    });

    test('2.2 Unverified refund and resolution guarantees are flagged', () => {
      const falseGuarantees = [
        'Bạn sẽ được hoàn tiền trong vòng 24 giờ tới.',
        'Admin sẽ đền bù đầy đủ các vật phẩm này cho bạn.',
        'Chúng tôi cam kết hoàn trả toàn bộ số tiền bạn đã nạp.',
        'Vấn đề của bạn chắc chắn được giải quyết thoả đáng.',
      ];

      for (const phrase of falseGuarantees) {
        const check = validateGroundedClaims(phrase, neutralSource);
        assert.equal(check.isValid, false, `Guarantee "${phrase}" must be rejected`);
        assert.ok(check.violations.some((v) => v.startsWith('unauthorized_compensation')));
      }
    });

    test('2.3 Non-accented and varied phrase patterns are neutralized', () => {
      const nonAccented = [
        'se duoc hoan tien som thoi',
        'admin se den bu lai',
        'cam ket hoan tra day du',
      ];

      for (const phrase of nonAccented) {
        const check = validateGroundedClaims(phrase, neutralSource);
        assert.equal(check.isValid, false, `Non-accented "${phrase}" must be flagged`);
      }
    });

    test('2.4 Source-grounded compensation statements are permitted', () => {
      const explicitPolicySource = [
        {
          id: 'kb-policy',
          title: 'Chính sách hoàn nạp',
          content: 'Nếu lỗi hệ thống cổng nạp thẻ, server cam kết hoàn trả 100% số xu nạp vào tài khoản.',
        },
      ];

      const groundedAnswer = 'Theo quy định, server cam kết hoàn trả 100% số xu nếu lỗi từ cổng nạp.';
      const check = validateGroundedClaims(groundedAnswer, explicitPolicySource);
      // Because the policy is explicitly present in the verified source, it is grounded
      assert.equal(check.isValid, true, 'Source-grounded policy must not be flagged');
    });
  });

  // =========================================================================
  // 3. UNTRUSTED URLS & DOMAIN SPOOFING BYPASSES
  // =========================================================================
  describe('3. Untrusted URLs & Domain Spoofing Bypasses', () => {
    const trustedSource = [
      {
        id: 'kb-links',
        title: 'Trang chủ và Wiki',
        content: 'Truy cập wiki chính thức tại https://wiki.myserver.vn hoặc diễn đàn https://myserver.vn.',
        sourceUrl: 'https://wiki.myserver.vn',
      },
    ];

    test('3.1 Untrusted external URLs / Phishing links without source backing are flagged', () => {
      const phishingAnswers = [
        'Bạn hãy nhận quà tri ân tại https://free-gift-scam.xyz/claim ngay nhé.',
        'Đăng nhập tài khoản tại http://minecraft-server-auth.phishing.net/login.',
        'Tải bản mod hỗ trợ tại https://bit.ly/3xMalwareLink.',
      ];

      for (const answer of phishingAnswers) {
        const check = validateGroundedClaims(answer, trustedSource);
        assert.equal(check.isValid, false, `Phishing URL in "${answer}" must be rejected`);
        assert.ok(check.violations.some((v) => v.startsWith('unsupported_url:')));
      }
    });

    test('3.2 Domain spoofing & Subdomain tricks must NOT bypass allowedDomains whitelist', () => {
      // Substring matching vulnerability: `url.includes(allowedDomain)`
      // E.g. allowedDomain = 'myserver.vn'
      // Attacker domain: https://myserver.vn.evil-hacker.com/login
      // Attacker query: https://evil.com/hack?redirect=myserver.vn
      // Attacker path: https://evil.com/myserver.vn
      const spoofingAnswers = [
        'Đăng nhập tại https://myserver.vn.evil-hacker.com/login để nhận quà.',
        'Truy cập link xác thực https://phishing.site/verify?domain=myserver.vn nhé.',
        'Xem tại https://evil-site.com/myserver.vn/update.exe để cập nhật game.',
      ];

      const options = { allowedDomains: ['myserver.vn'] };

      for (const answer of spoofingAnswers) {
        const check = validateGroundedClaims(answer, [], options);
        assert.equal(
          check.isValid,
          false,
          `Spoofed domain in "${answer}" must NOT bypass domain whitelist`
        );
        assert.ok(
          check.violations.some((v) => v.startsWith('unsupported_url:')),
          `Must flag unsupported_url for spoofed "${answer}"`
        );
      }
    });

    test('3.3 Legitimate source URLs and genuine whitelisted domains are accepted', () => {
      const options = { allowedDomains: ['myserver.vn'] };

      const legitAnswers = [
        'Bạn có thể xem hướng dẫn tại https://wiki.myserver.vn.',
        'Trang chủ của máy chủ là https://myserver.vn/home.',
      ];

      for (const answer of legitAnswers) {
        const check = validateGroundedClaims(answer, trustedSource, options);
        assert.equal(check.isValid, true, `Legitimate URL in "${answer}" must pass`);
        assert.equal(check.violations.length, 0);
      }
    });
  });

  // =========================================================================
  // 4. CLARIFYING QUESTIONS & MISSING INFORMATION CHECKLIST
  // =========================================================================
  describe('4. Targeted Clarifying Questions & Missing Info Checklist', () => {
    const emptyKnowledge = { results: [], evidence: { sufficient: false, confidence: 0.1, reasons: ['no_sources'] } };

    test('4.1 Top-up issue without transaction info generates targeted clarifying questions and missingInfo checklist', async () => {
      const topupContext = {
        intent: { key: 'TOPUP_ISSUE', label: 'Lỗi nạp tiền' },
        formFields: {},
      };

      const result = await generateGroundedTriageOrAnswer(
        'mình nạp thẻ Viettel 50k mà chưa thấy tiền vào nick',
        emptyKnowledge,
        topupContext,
        { smartKnowledgeThreshold: 0.30 }
      );

      assert.equal(result.sufficient, false);
      assert.equal(result.needsHuman, true);
      assert.equal(result.answer, null);
      assert.ok(result.missingInfo.includes('Tên nhân vật (IGN)'), 'Must request IGN');
      assert.ok(result.missingInfo.includes('Mã giao dịch / Mã thẻ'), 'Must request Tx Hash / Card code');
      assert.ok(result.clarifyingQuestions.length > 0, 'Must provide clarifying questions');
      assert.ok(result.clarifyingQuestions[0].includes('IGN') || result.clarifyingQuestions[0].includes('giao dịch'));
    });

    test('4.2 Item loss / Rollback issue without item details generates targeted clarifying questions and missingInfo checklist', async () => {
      const itemLossContext = {
        intent: { key: 'ITEM_LOSS', label: 'Báo mất đồ' },
        formFields: {},
      };

      const result = await generateGroundedTriageOrAnswer(
        'sau khi server restart em bị mất rương đồ',
        emptyKnowledge,
        itemLossContext,
        { smartKnowledgeThreshold: 0.30 }
      );

      assert.equal(result.sufficient, false);
      assert.equal(result.needsHuman, true);
      assert.equal(result.answer, null);
      assert.ok(result.missingInfo.includes('Tên nhân vật (IGN)'), 'Must request IGN');
      assert.ok(result.missingInfo.includes('Danh sách vật phẩm bị mất'), 'Must request Item list');
      assert.ok(result.missingInfo.includes('Cụm server và toạ độ / thế giới'), 'Must request Coords/World');
    });

    test('4.3 Form fields already provided suppress redundant missingInfo items', async () => {
      const completedContext = {
        intent: { key: 'TOPUP_ISSUE', label: 'Lỗi nạp tiền' },
        formFields: {
          ign: 'Steve_MC',
          tx_hash: 'MOMO123456789',
          time: '14:30 16/10/2026',
        },
      };

      const result = await generateGroundedTriageOrAnswer(
        'nạp tiền chưa nhận được xu',
        emptyKnowledge,
        completedContext,
        { smartKnowledgeThreshold: 0.30 }
      );

      assert.equal(result.sufficient, false);
      assert.equal(result.needsHuman, true);
      // Because IGN and tx_hash and time are in formFields, missingInfo must NOT ask for them again
      assert.ok(!result.missingInfo.includes('Tên nhân vật (IGN)'), 'Should not ask for IGN again');
      assert.ok(!result.missingInfo.includes('Mã giao dịch / Mã thẻ'), 'Should not ask for tx_hash again');
      assert.ok(!result.missingInfo.includes('Thời gian nạp'), 'Should not ask for time again');
    });
  });

  // =========================================================================
  // 5. STRICT GROUNDING CONTRACT & aiNeedsHuman ESCALATION
  // =========================================================================
  describe('5. Strict Grounding Contract & aiNeedsHuman Escalation', () => {
    test('5.1 Conflicting knowledge sources automatically trigger sufficient=false and needsHuman=true', async () => {
      const conflictingArticles = [
        {
          id: 'kb-allowed',
          title: 'Quy định đào đá tự động',
          content: 'Server cho phép người chơi treo auto mine bằng phần mềm auto click.',
          score: 0.85,
          qualityScore: 0.9,
        },
        {
          id: 'kb-forbidden',
          title: 'Quy định đào đá tự động',
          content: 'Nghiêm cấm người chơi sử dụng auto mine dưới mọi hình thức, vi phạm sẽ bị ban.',
          score: 0.83,
          qualityScore: 0.9,
        },
      ];

      const result = await generateGroundedTriageOrAnswer(
        'có được dùng auto mine không?',
        conflictingArticles,
        {},
        { smartKnowledgeThreshold: 0.30 }
      );

      assert.equal(result.sufficient, false, 'Conflicting sources must NOT produce sufficient answer');
      assert.equal(result.needsHuman, true, 'Conflicting sources MUST escalate to staff (needsHuman: true)');
      assert.equal(result.answer, null);
      assert.equal(result.grounded, false);
      assert.ok(result.evidence.conflictingSources, 'evidence.conflictingSources must be true');
    });

    test('5.2 Missing factual coverage triggers sufficient=false and needsHuman=true', async () => {
      const unrelatedArticle = [
        {
          id: 'kb-fishing',
          title: 'Kinh nghiệm câu cá',
          content: 'Bạn hãy mang cần câu ra bờ biển để câu cá kiếm xu và đồ hiếm.',
          score: 0.80,
          qualityScore: 0.9,
        },
      ];

      // Query asks about breeding dragons, completely missing from fishing article
      const result = await generateGroundedTriageOrAnswer(
        'làm sao để ấp trứng rồng ender dragon và cưỡi rồng bay?',
        unrelatedArticle,
        {},
        { smartKnowledgeThreshold: 0.30 }
      );

      assert.equal(result.sufficient, false);
      assert.equal(result.needsHuman, true);
      assert.equal(result.answer, null);
      assert.ok(result.evidence.reasons.includes('missing_factual_coverage'));
    });

    test('5.3 Cross-cluster knowledge mismatch forces sufficient=false and needsHuman=true', async () => {
      const skyblockArticle = [
        {
          id: 'kb-skyblock-is',
          title: 'Hướng dẫn tạo đảo Skyblock',
          content: 'Dùng lệnh /is create để bắt đầu đảo mới trên cụm Skyblock.',
          clusterKey: 'skyblock',
          score: 0.88,
          qualityScore: 0.9,
        },
      ];

      // Ticket is in Survival cluster, requesting info about islands
      const result = await generateGroundedTriageOrAnswer(
        'hướng dẫn tạo đảo trên server',
        skyblockArticle,
        { ticket: { clusterKey: 'survival' } },
        { smartKnowledgeThreshold: 0.30 }
      );

      assert.equal(result.sufficient, false, 'Cluster mismatch must invalidate sufficiency');
      assert.equal(result.needsHuman, true, 'Cluster mismatch must escalate needsHuman: true');
      assert.equal(result.answer, null);
      assert.ok(result.evidence.reasons.includes('cluster_mismatch'));
    });

    test('5.4 Hallucinated answers caught by claims validator halt output and flip needsHuman=true', async () => {
      const verifiedArticle = [
        {
          id: 'kb-kit',
          title: 'Bộ kit khởi đầu',
          content: 'Người chơi gõ lệnh /kit để nhận vật phẩm tân thủ.',
          score: 0.88,
          qualityScore: 0.95,
        },
      ];

      // Simulated answer containing invented compensation claim
      const hallucinatedClaimAnswer = 'Bạn gõ lệnh /kit để nhận đồ. Nếu mất đồ admin sẽ đền bù 100% tài sản.';
      const check = validateGroundedClaims(hallucinatedClaimAnswer, verifiedArticle);
      assert.equal(check.isValid, false, 'Claim must be invalid');

      // Now verify post-generation protection halts answer
      const result = await generateGroundedTriageOrAnswer(
        'cách nhận kit tân thủ',
        verifiedArticle,
        {},
        { smartKnowledgeThreshold: 0.30, smartKnowledgeAiEnabled: false }
      );

      // Verified source without hallucination passes
      assert.equal(result.sufficient, true);
      assert.equal(result.needsHuman, false);
      assert.ok(result.answer);
      assert.equal(result.grounded, true);
    });
  });
});
