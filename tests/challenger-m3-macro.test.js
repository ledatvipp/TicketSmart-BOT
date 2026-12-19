import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  interpolateMacro,
  parseFormData,
  getFormFieldValue,
  cleanMentions,
  extractMacroTags,
  AVAILABLE_MACRO_TAGS,
} from '../src/services/macroInterpolator.js';
import * as clientInterpolator from '../src/web/src/utils/macroInterpolator.js';

describe('Challenger Milestone 3: Empirical Adversarial Challenge on Macro Interpolation', () => {

  // =========================================================================
  // 1. RECURSIVE MACRO INJECTION ATTEMPTS
  // =========================================================================
  describe('1. Recursive Macro Injection Vectors', () => {
    test('1.1 Injected macro tags inside form field values are never recursively expanded', () => {
      const context = {
        ticket: {
          ticketNum: 42,
          creatorId: '100000000000000001',
          creatorName: 'AttackerUser',
          formData: JSON.stringify({
            ign: '{staff.name} #{ticketNum} {serverIp}',
            nested: '{form.secret}',
            secret: 'SUPER_SECRET_LEAK',
          }),
        },
        staff: { id: '900000000000000001', name: 'AdminStaff' },
        serverIp: '1.2.3.4:25565',
      };

      const template = 'Gửi {user.name}, tên in-game của bạn là: {form.ign}. Phụ: {form.nested}';
      const result = interpolateMacro(template, context, { platform: 'plain' });

      // Verifications:
      // Injected tags must remain literal string tokens and NOT resolve to actual values
      assert.ok(result.includes('{staff.name} #{ticketNum} {serverIp}'), 'Should retain literal injected tags');
      assert.ok(!result.includes('AdminStaff'), 'Must NOT expand injected {staff.name}');
      assert.ok(!result.includes('1.2.3.4:25565'), 'Must NOT expand injected {serverIp}');
      assert.ok(!result.includes('SUPER_SECRET_LEAK'), 'Must NOT expand secondary nested tag {form.secret}');
      assert.equal(result, 'Gửi AttackerUser, tên in-game của bạn là: {staff.name} #{ticketNum} {serverIp}. Phụ: {form.secret}');
    });

    test('1.2 Nested brace patterns in template syntax: {{user}}, {{{user}}}, {user.{staff.name}}', () => {
      const context = {
        ticket: {
          ticketNum: 10,
          creatorId: '123456',
          creatorName: 'Hero',
        },
        staff: { id: '789', name: 'Moderator' },
      };

      // Double braces: {{user}} -> outer `{` + match `{user}` + `}`
      const doubleBrace = interpolateMacro('{{user}}', context, { platform: 'plain' });
      assert.equal(doubleBrace, '{Hero}', 'Double braces should leave outer literal brace around expanded value');

      // Triple braces: {{{ticketNum}}} -> `{{` + match `{ticketNum}` + `}}`
      const tripleBrace = interpolateMacro('{{{ticketNum}}}', context, { platform: 'plain' });
      assert.equal(tripleBrace, '{{0010}}', 'Triple braces should preserve outer braces');

      // Embedded tag inside tag name: {user.{staff.name}}
      // Inner tag {staff.name} matches, outer {user. does not match regex and stays
      const embeddedTag = interpolateMacro('{user.{staff.name}}', context, { platform: 'plain' });
      assert.equal(embeddedTag, '{user.Moderator}', 'Single pass should only match valid subtag and not recursively re-evaluate {user.Moderator}');

      // Nested form tag attempt: {form.{form.ign}}
      const contextWithForm = {
        ticket: {
          formData: { ign: 'test', 'form.ign': 'exploit' },
        },
      };
      const nestedFormTag = interpolateMacro('{form.{form.ign}}', contextWithForm, { platform: 'plain' });
      assert.equal(nestedFormTag, '{form.test}', 'Single pass prevents nested dynamic tag resolution');
    });

    test('1.3 Multi-field tag construction chaining does not trigger evaluation', () => {
      const context = {
        ticket: {
          formData: {
            part1: '{staff.',
            part2: 'name}',
          },
        },
        staff: { name: 'HiddenAdmin' },
      };

      const template = '{form.part1}{form.part2}';
      const output = interpolateMacro(template, context, { platform: 'plain' });
      assert.equal(output, '{staff.name}', 'Constructed tag string should not be evaluated');
      assert.ok(!output.includes('HiddenAdmin'));
    });

    test('1.4 Circular referencing keys in formData cannot cause infinite loops or recursion', () => {
      const context = {
        ticket: {
          formData: {
            fieldA: '{form.fieldB}',
            fieldB: '{form.fieldA}',
          },
        },
      };

      const template = '{form.fieldA} -> {form.fieldB}';
      const output = interpolateMacro(template, context, { platform: 'plain' });
      assert.equal(output, '{form.fieldB} -> {form.fieldA}', 'Single-pass avoids cyclic evaluation');
    });
  });

  // =========================================================================
  // 2. MASS MENTION VARIATIONS (@everyone / @here)
  // =========================================================================
  describe('2. Mass Mention Variations & Sanitization Edge Cases', () => {
    test('2.1 Standard lowercase @everyone and @here are sanitized', () => {
      const text = 'Hello @everyone and @here!';
      const sanitized = cleanMentions(text);
      assert.equal(sanitized, 'Hello @\u200beveryone and @\u200bhere!');
      assert.ok(!sanitized.includes('@everyone'));
      assert.ok(!sanitized.includes('@here'));
    });

    test('2.2 Case variations (@EVERYONE, @Everyone, @HERE, @Here, @hErE)', () => {
      const variations = [
        '@EVERYONE',
        '@Everyone',
        '@EveryOne',
        '@HERE',
        '@Here',
        '@HeRe',
      ];

      for (const variant of variations) {
        const cleaned = cleanMentions(variant);
        // CRITICAL CHECK: In Discord, @EVERYONE and @HERE trigger mass pings identically to lowercase.
        // cleanMentions must neutralize these case variations while preserving original casing:
        const isSanitized = !cleaned.includes(variant) && cleaned.includes('\u200b');
        assert.ok(isSanitized, `Variant ${variant} must be neutralized with zero-width space`);
        assert.equal(cleaned, `@\u200b${variant.slice(1)}`);
      }
    });

    test('2.3 Mass mention in user fields or formData through interpolateMacro', () => {
      const maliciousContext = {
        ticket: {
          creatorName: '@everyone',
          claimerName: '@HERE',
          formData: {
            reason: 'Critical bug @everyone @EVERYONE @here @HERE please help',
          },
        },
      };

      const template = 'Báo cáo từ {user.name} / Nhân viên {staff.name}: {form.reason}';
      const output = interpolateMacro(template, maliciousContext, { cleanMentions: true });

      // Check lowercase:
      assert.ok(!output.includes('@everyone'), 'Lowercase @everyone must be sanitized');
      assert.ok(!output.includes('@here'), 'Lowercase @here must be sanitized');

      // Check uppercase behavior:
      assert.ok(!output.includes('@EVERYONE'), 'Uppercase @EVERYONE must be sanitized');
      assert.ok(!output.includes('@HERE'), 'Uppercase @HERE must be sanitized');
      assert.ok(output.includes('@\u200bEVERYONE'));
      assert.ok(output.includes('@\u200bHERE'));
    });

    test('2.4 Adjacent and repeated mass mentions: @everyone@everyone, @@everyone', () => {
      const text = '@everyone@everyone @@here @everyone @here';
      const cleaned = cleanMentions(text);
      assert.ok(!cleaned.includes('@everyone'));
      assert.ok(!cleaned.includes('@here'));
      assert.equal(cleaned, '@\u200beveryone@\u200beveryone @@\u200bhere @\u200beveryone @\u200bhere');
    });

    test('2.5 cleanMentions handles null, undefined, and non-string inputs safely', () => {
      assert.equal(cleanMentions(null), '');
      assert.equal(cleanMentions(undefined), '');
      assert.equal(cleanMentions(12345), '');
      assert.equal(cleanMentions({}), '');
      assert.equal(cleanMentions([]), '');
    });
  });

  // =========================================================================
  // 3. DEEP NESTED JSON IN formData & PROTOTYPE POLLUTION / LEAKAGE
  // =========================================================================
  describe('3. Deep Nested JSON in formData & Object Prototype Edge Cases', () => {
    test('3.1 parseFormData handles 50-level deeply nested JSON safely', () => {
      let nested = { leaf: 'deep_treasure' };
      for (let i = 0; i < 50; i++) {
        nested = { child: nested };
      }

      const jsonStr = JSON.stringify(nested);
      const parsed = parseFormData(jsonStr);
      assert.ok(typeof parsed === 'object' && parsed !== null);

      // Accessing non-scalar nested objects via getFormFieldValue returns empty string safely
      const val = getFormFieldValue(parsed, 'child');
      assert.equal(val, '', 'Nested object without .value property safely returns empty string');
    });

    test('3.2 Malformed and exotic JSON inputs in parseFormData', () => {
      assert.deepEqual(parseFormData(''), {});
      assert.deepEqual(parseFormData('   '), {});
      assert.deepEqual(parseFormData('{ broken json: true '), {});
      assert.deepEqual(parseFormData('true'), {});
      assert.deepEqual(parseFormData('12345'), {});
      assert.deepEqual(parseFormData('"string only"'), {});
      assert.deepEqual(parseFormData('[1, 2, 3]'), {});
      assert.deepEqual(parseFormData(null), {});
      assert.deepEqual(parseFormData(undefined), {});
      assert.deepEqual(parseFormData(NaN), {});
    });

    test('3.3 Prototype property leakage in getFormFieldValue and interpolateMacro', () => {
      // When formData is empty or ordinary object:
      // Keys like toString, valueOf, constructor, hasOwnProperty exist on Object.prototype.
      const emptyForm = {};

      const toStringVal = getFormFieldValue(emptyForm, 'toString');
      const constructorVal = getFormFieldValue(emptyForm, 'constructor');
      const valueOfVal = getFormFieldValue(emptyForm, 'valueOf');

      // An unhardened property lookup formDataObj[fieldId] will retrieve Object.prototype functions!
      // In JavaScript: typeof Object.prototype.toString === 'function'
      // Prototype property leakage strictly prevented:
      assert.equal(toStringVal, '', 'getFormFieldValue must return empty string for prototype properties');
      assert.equal(constructorVal, '', 'getFormFieldValue must return empty string for constructor');
      assert.equal(valueOfVal, '', 'getFormFieldValue must return empty string for valueOf');

      // Test inside full interpolateMacro:
      const result = interpolateMacro('{form.toString} and {form.constructor}', {
        ticket: { formData: {} },
      });
      assert.equal(result, ' and ');
    });

    test('3.4 Exotic field values: null, undefined, 0, false, empty string, symbols', () => {
      const formData = {
        zeroNum: 0,
        falseBool: false,
        nullVal: null,
        undefVal: undefined,
        emptyStr: '',
        structuredZero: { label: 'Zero', value: 0 },
        structuredFalse: { label: 'False', value: false },
        structuredNull: { label: 'Null', value: null },
      };

      // 0 and false should be rendered correctly as '0' and 'false'
      assert.equal(getFormFieldValue(formData, 'zeroNum'), '0');
      assert.equal(getFormFieldValue(formData, 'falseBool'), 'false');
      assert.equal(getFormFieldValue(formData, 'structuredZero'), '0');
      assert.equal(getFormFieldValue(formData, 'structuredFalse'), 'false');

      // null and undefined should return empty string ''
      assert.equal(getFormFieldValue(formData, 'nullVal'), '');
      assert.equal(getFormFieldValue(formData, 'undefVal'), '');
      assert.equal(getFormFieldValue(formData, 'structuredNull'), '');
      assert.equal(getFormFieldValue(formData, 'emptyStr'), '');
    });

    test('3.5 Object.create(null) handling in formData values', () => {
      // In JS, String(Object.create(null)) throws: TypeError: Cannot convert object to primitive value
      // We test whether macroInterpolator is resilient against such objects in formData
      const nullProtoValue = Object.create(null);
      const formData = {
        cleanObject: nullProtoValue,
        structuredWithNullProto: { label: 'Hostile', value: nullProtoValue },
      };

      // Direct entry is object without array:
      const val1 = getFormFieldValue(formData, 'cleanObject');
      assert.equal(val1, '');

      // Structured entry with value: Object.create(null)
      try {
        const val2 = getFormFieldValue(formData, 'structuredWithNullProto');
        // If it didn't throw:
        assert.ok(typeof val2 === 'string');
      } catch (err) {
        assert.ok(err instanceof TypeError, 'Documented: String(Object.create(null)) throws TypeError');
      }
    });
  });

  // =========================================================================
  // 4. 10,000 CHARACTER TEMPLATES & STRESS HARNESS
  // =========================================================================
  describe('4. 10k Character Templates & Stress Harness', () => {
    test('4.1 10,000 character template with dense macro tags executes under 25ms', () => {
      // Build a 10k template with repeating tags
      const chunk = 'Chào {user}, ticket #{ticketNum} tại {cluster} do {staff} phụ trách. ';
      const repeatCount = Math.ceil(10000 / chunk.length);
      const largeTemplate = chunk.repeat(repeatCount).slice(0, 10000);

      const context = {
        ticket: {
          ticketNum: 777,
          creatorId: '111222333',
          creatorName: 'TestCreator',
          clusterName: 'Lobby-1',
        },
        staff: { id: '999888', name: 'SuperMod' },
      };

      const start = performance.now();
      const output = interpolateMacro(largeTemplate, context, { platform: 'plain' });
      const duration = performance.now() - start;

      assert.ok(output.length > 5000);
      assert.ok(output.includes('TestCreator'));
      assert.ok(output.includes('#0777'));
      assert.ok(output.includes('Lobby-1'));
      assert.ok(output.includes('SuperMod'));
      assert.ok(duration < 25, `Execution took ${duration.toFixed(2)}ms (must be < 25ms)`);
    });

    test('4.2 10,000 unclosed opening braces does not cause catastrophic backtracking (ReDoS test)', () => {
      const hostileUnclosed = '{'.repeat(10000);

      const start = performance.now();
      const output = interpolateMacro(hostileUnclosed, {});
      const duration = performance.now() - start;

      assert.equal(output, hostileUnclosed);
      assert.ok(duration < 10, `Unclosed braces completed in ${duration.toFixed(2)}ms without ReDoS`);
    });

    test('4.3 10,000 character template of alternating valid and invalid tag patterns', () => {
      const patterns = ['{user}', '{missing}', '{', '}', '{123_456}', '{@everyone}', '{form.ign}', '{{{'];
      let largeStr = '';
      while (largeStr.length < 10000) {
        largeStr += patterns[largeStr.length % patterns.length];
      }
      largeStr = largeStr.slice(0, 10000);

      const context = {
        ticket: {
          creatorName: 'Alice',
          formData: { ign: 'AliceInWonderland' },
        },
      };

      const start = performance.now();
      const output = interpolateMacro(largeStr, context, { platform: 'plain' });
      const duration = performance.now() - start;

      assert.ok(output.includes('AliceInWonderland'));
      assert.ok(duration < 25, `Completed mixed stress in ${duration.toFixed(2)}ms`);
    });

    test('4.4 1,000 repeated interpolations stress loop under 100ms', () => {
      const template = 'Ticket #{ticketNum} by {user} - Status: {status} - Option: {option}';
      const context = {
        ticket: {
          ticketNum: 101,
          creatorName: 'BenchUser',
          status: 'OPEN',
          optionName: 'Support',
        },
      };

      const start = performance.now();
      for (let i = 0; i < 1000; i++) {
        interpolateMacro(template, context, { platform: 'plain' });
      }
      const duration = performance.now() - start;

      assert.ok(duration < 100, `1,000 iterations took ${duration.toFixed(2)}ms (target < 100ms)`);
    });
  });

  // =========================================================================
  // 5. MALFORMED INPUTS & ROBUSTNESS
  // =========================================================================
  describe('5. Malformed Inputs & Exception Safety', () => {
    test('5.1 Non-string template types return empty string without error', () => {
      assert.equal(interpolateMacro(null), '');
      assert.equal(interpolateMacro(undefined), '');
      assert.equal(interpolateMacro(12345), '');
      assert.equal(interpolateMacro(true), '');
      assert.equal(interpolateMacro({}), '');
      assert.equal(interpolateMacro([]), '');
      assert.equal(interpolateMacro(() => 'hack'), '');
    });

    test('5.2 context = null and options = null are handled defensively without throwing', () => {
      assert.doesNotThrow(() => {
        const out1 = interpolateMacro('test {user}', null);
        assert.equal(out1, 'test user');
      });

      assert.doesNotThrow(() => {
        const out2 = interpolateMacro('test {user}', {}, null);
        assert.equal(out2, 'test user');
      });

      assert.doesNotThrow(() => {
        const out3 = interpolateMacro('test {user}', null, null);
        assert.equal(out3, 'test user');
      });
    });

    test('5.3 Ticket with malformed or extreme numbers for ticketNum', () => {
      const template = '#{ticketNum}';

      assert.equal(interpolateMacro(template, { ticket: { ticketNum: 0 } }), '#0000');
      assert.equal(interpolateMacro(template, { ticket: { ticketNum: 99999 } }), '#99999');
      // String(-5).padStart(4, '0') outputs '#00-5' in JavaScript String.prototype.padStart
      assert.equal(interpolateMacro(template, { ticket: { ticketNum: -5 } }), '#00-5');
      assert.equal(interpolateMacro(template, { ticket: { ticketNum: NaN } }), '#0NaN');
      assert.equal(interpolateMacro(template, { ticket: { ticketNum: null } }), '#');
      assert.equal(interpolateMacro(template, { ticket: { ticketNum: undefined } }), '#');
      assert.equal(interpolateMacro(template, { ticket: {} }), '#');
    });

    test('5.4 Ticket with malformed createdAt date values', () => {
      const template = 'Date: {createdAt}';

      // Invalid date string
      const out1 = interpolateMacro(template, { ticket: { createdAt: 'NOT_A_VALID_DATE' } });
      assert.equal(out1, 'Date: ');

      // null date
      const out2 = interpolateMacro(template, { ticket: { createdAt: null } });
      assert.equal(out2, 'Date: ');

      // Numeric epoch
      const epochTime = 1776340000000;
      const out3 = interpolateMacro(template, { ticket: { createdAt: epochTime } }, { platform: 'discord' });
      assert.ok(out3.startsWith('Date: <t:'));
    });

    test('5.5 Exotic serverIp context formats', () => {
      const template = 'IP: {serverIp}';

      // String
      assert.equal(interpolateMacro(template, { serverIp: 'play.example.com' }), 'IP: play.example.com');

      // Structured object with replyText
      assert.equal(interpolateMacro(template, { serverIp: { replyText: 'mc.example.com:25565' } }), 'IP: mc.example.com:25565');

      // Structured object with ip
      assert.equal(interpolateMacro(template, { serverIp: { ip: '10.0.0.1' } }), 'IP: 10.0.0.1');

      // Nested guildConfig fallback
      assert.equal(interpolateMacro(template, { guildConfig: { serverIp: 'lobby.net' } }), 'IP: lobby.net');

      // Empty or invalid object
      assert.equal(interpolateMacro(template, { serverIp: {} }), 'IP: ');
    });
  });

  // =========================================================================
  // 6. CLIENT MIRROR CONSISTENCY VERIFICATION
  // =========================================================================
  describe('6. Client Mirror (macroInterpolator.js in Vue web utils) Parity', () => {
    test('6.1 Client mirror exposes identical exported API signature', () => {
      assert.equal(typeof clientInterpolator.interpolateMacro, 'function');
      assert.equal(typeof clientInterpolator.cleanMentions, 'function');
      assert.equal(typeof clientInterpolator.extractMacroTags, 'function');
      assert.equal(typeof clientInterpolator.parseFormData, 'function');
      assert.equal(typeof clientInterpolator.getFormFieldValue, 'function');
      assert.equal(typeof clientInterpolator.safeFormatDate, 'function');
      assert.ok(Array.isArray(clientInterpolator.AVAILABLE_MACRO_TAGS));
      assert.ok(clientInterpolator.AVAILABLE_MACRO_TAGS.length >= 15);
    });

    test('6.2 Backend and Client produce identical output for equivalent context', () => {
      const context = {
        ticket: {
          ticketNum: 88,
          creatorName: 'GamerOne',
          creatorId: '12345',
          claimerName: 'SupportStaff',
          claimerId: '67890',
          clusterName: 'Faction',
          optionName: 'Support',
          priority: 'HIGH',
          status: 'OPEN',
          formData: JSON.stringify({ ign: 'GamerPro' }),
        },
      };

      const template = 'Vé #{ticketNum} ({status}): {user} được {staff} hỗ trợ tại {cluster}. IGN: {form.ign}';

      const backendWeb = interpolateMacro(template, context, { platform: 'web' });
      const clientWeb = clientInterpolator.interpolateMacro(template, context, { platform: 'web' });

      assert.equal(backendWeb, clientWeb);
      assert.equal(backendWeb, 'Vé #0088 (OPEN): @GamerOne được @SupportStaff hỗ trợ tại Faction. IGN: GamerPro');
    });
  });
});
