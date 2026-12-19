import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  interpolateMacro,
  parseFormData,
  getFormFieldValue,
  AVAILABLE_MACRO_TAGS,
  extractMacroTags,
  cleanMentions,
  safeFormatDate,
} from '../src/services/macroInterpolator.js';

describe('Feature 9: Dynamic Canned Macros Engine (macroInterpolator)', () => {
  test('AVAILABLE_MACRO_TAGS contains 15+ documented tags', () => {
    assert.ok(AVAILABLE_MACRO_TAGS.length >= 15);
    const tags = AVAILABLE_MACRO_TAGS.map((t) => t.tag);
    assert.ok(tags.includes('{user}'));
    assert.ok(tags.includes('{user.id}'));
    assert.ok(tags.includes('{user.name}'));
    assert.ok(tags.includes('{staff}'));
    assert.ok(tags.includes('{staff.id}'));
    assert.ok(tags.includes('{staff.name}'));
    assert.ok(tags.includes('{ticketNum}'));
    assert.ok(tags.includes('{cluster}'));
    assert.ok(tags.includes('{option}'));
    assert.ok(tags.includes('{priority}'));
    assert.ok(tags.includes('{serverIp}'));
    assert.ok(tags.includes('{createdAt}'));
    assert.ok(tags.includes('{channel}'));
    assert.ok(tags.includes('{status}'));
    assert.ok(tags.includes('{form.<fieldId>}'));
  });

  test('extractMacroTags extracts unique tag list from template', () => {
    const template = 'Xin chào {user}, ticket #{ticketNum} của {user} đã được {staff} xử lý tại {cluster}.';
    const tags = extractMacroTags(template);
    assert.deepEqual(tags.sort(), ['{cluster}', '{staff}', '{ticketNum}', '{user}'].sort());
  });

  test('parseFormData safely parses objects, JSON strings, and handles malformed input', () => {
    assert.deepEqual(parseFormData(null), {});
    assert.deepEqual(parseFormData(''), {});
    assert.deepEqual(parseFormData('{ invalid json'), {});
    assert.deepEqual(parseFormData({ ign: { label: 'In-game Name', value: 'Alex' } }), {
      ign: { label: 'In-game Name', value: 'Alex' },
    });
    assert.deepEqual(
      parseFormData('{"ign":{"label":"In-game Name","value":"Alex"}}'),
      { ign: { label: 'In-game Name', value: 'Alex' } }
    );
  });

  test('getFormFieldValue handles structured objects, scalar values, and case-insensitive keys', () => {
    const formData = {
      IGN: { label: 'Tên nhân vật', value: 'Steve' },
      reason: 'Bị kẹt tài khoản',
      emptyField: { label: 'Trống', value: null },
    };

    assert.equal(getFormFieldValue(formData, 'IGN'), 'Steve');
    assert.equal(getFormFieldValue(formData, 'ign'), 'Steve'); // case-insensitive
    assert.equal(getFormFieldValue(formData, 'reason'), 'Bị kẹt tài khoản');
    assert.equal(getFormFieldValue(formData, 'REASON'), 'Bị kẹt tài khoản');
    assert.equal(getFormFieldValue(formData, 'emptyField'), '');
    assert.equal(getFormFieldValue(formData, 'nonExistent'), '');
  });

  test('Single-Pass Regex strictly prevents Recursive Macro Injection', () => {
    // Malicious user enters macro tags as form answers to extract or manipulate output
    const context = {
      ticket: {
        ticketNum: 42,
        creatorId: '111111111111111111',
        creatorName: 'Attacker',
        formData: JSON.stringify({
          ign: { label: 'IGN', value: '{staff.name} {serverIp}' },
          exploit: { label: 'Exploit', value: '{ticketNum} {user}' },
        }),
      },
      staff: { id: '999999999999999999', name: 'SecretAdmin' },
      serverIp: '192.168.1.100',
    };

    const template = 'User {user.name} reported IGN: {form.ign}.';
    const result = interpolateMacro(template, context, { platform: 'plain' });

    // The output MUST contain the literal '{staff.name} {serverIp}', NOT 'SecretAdmin 192.168.1.100'
    assert.equal(result, 'User Attacker reported IGN: {staff.name} {serverIp}.');
    assert.ok(!result.includes('SecretAdmin'));
    assert.ok(!result.includes('192.168.1.100'));
  });

  test('cleanMentions neutralizes @everyone and @here', () => {
    assert.equal(cleanMentions('@everyone hello @here'), '@\u200beveryone hello @\u200bhere');

    const context = {
      ticket: {
        creatorName: 'User',
        formData: { note: { label: 'Note', value: 'Call @everyone and @here please' } },
      },
    };
    const template = 'Note from user: {form.note}';
    const result = interpolateMacro(template, context, { cleanMentions: true });
    assert.ok(!result.includes('@everyone'));
    assert.ok(!result.includes('@here'));
    assert.ok(result.includes('@\u200beveryone'));
    assert.ok(result.includes('@\u200bhere'));
  });

  test('Platform formatting: Discord vs Web vs Plain', () => {
    const createdAt = new Date('2026-10-16T12:00:00.000Z');
    const unixSeconds = Math.floor(createdAt.getTime() / 1000);

    const context = {
      ticket: {
        ticketNum: 7,
        creatorId: '123456789012345678',
        creatorName: 'NguyenVanA',
        channelId: '987654321098765432',
        createdAt,
        priority: 'HIGH',
        status: 'OPEN',
      },
      staff: { id: '888888888888888888', name: 'StaffX' },
    };

    const template = 'User {user} | Staff {staff} | Time {createdAt} | Channel {channel} | #{ticketNum}';

    // 1. Discord platform
    const discordOutput = interpolateMacro(template, context, { platform: 'discord' });
    assert.equal(
      discordOutput,
      `User <@123456789012345678> | Staff <@888888888888888888> | Time <t:${unixSeconds}:f> | Channel <#987654321098765432> | #0007`
    );

    // 2. Web platform
    const webOutput = interpolateMacro(template, context, { platform: 'web' });
    assert.ok(webOutput.includes('User @NguyenVanA'));
    assert.ok(webOutput.includes('Staff @StaffX'));
    assert.ok(webOutput.includes('#0007'));
    assert.ok(!webOutput.includes('<@'));

    // 3. Plain platform
    const plainOutput = interpolateMacro(template, context, { platform: 'plain' });
    assert.ok(plainOutput.includes('User NguyenVanA'));
    assert.ok(plainOutput.includes('Staff StaffX'));
    assert.ok(plainOutput.includes(createdAt.toISOString()));
    assert.ok(plainOutput.includes('#0007'));
  });

  test('Interpolates all 15+ variables correctly', () => {
    const createdAt = new Date('2026-10-16T12:00:00.000Z');
    const context = {
      ticket: {
        ticketNum: 105,
        creatorId: '10001',
        creatorName: 'TestUser',
        priority: 'URGENT',
        status: 'CLAIMED',
        channelId: '50001',
        createdAt,
        clusterName: 'Survival-1',
        optionName: 'Lỗi nạp thẻ',
        formData: JSON.stringify({
          cardSerial: { label: 'Số Seri', value: 'XYZ123456' },
        }),
      },
      staff: { id: '20001', name: 'SupportAgent' },
      serverIp: 'mc.myserver.net',
    };

    const template = [
      '{user.id}-{user.name}',
      '{staff.id}-{staff.name}',
      '{ticketNum}',
      '{cluster}',
      '{option}',
      '{priority}',
      '{serverIp}',
      '{status}',
      '{form.cardSerial}',
    ].join(' | ');

    const output = interpolateMacro(template, context, { platform: 'plain' });
    assert.equal(
      output,
      '10001-TestUser | 20001-SupportAgent | 0105 | Survival-1 | Lỗi nạp thẻ | URGENT | mc.myserver.net | CLAIMED | XYZ123456'
    );
  });

  test('Missing fields fallback safely and preserve unrecognized tags', () => {
    const context = {
      ticket: {
        ticketNum: 1,
        // no creator, staff, or formData
      },
    };

    const template = 'Hello {user}, ticket #{ticketNum}, staff: {staff}, missing: {form.missing}, math: {x + y}';
    const output = interpolateMacro(template, context, { platform: 'plain' });

    assert.equal(output, 'Hello user, ticket #0001, staff: Staff, missing: , math: {x + y}');
  });

  test('cleanMentions is strictly case-insensitive and preserves original casing', () => {
    const mixed = 'Ping @EVERYONE and @HERE, then @Everyone and @Here, or @hErE';
    const cleaned = cleanMentions(mixed);
    assert.equal(cleaned, 'Ping @\u200bEVERYONE and @\u200bHERE, then @\u200bEveryone and @\u200bHere, or @\u200bhErE');
    assert.ok(!cleaned.includes('@EVERYONE'));
    assert.ok(!cleaned.includes('@HERE'));
    assert.ok(!cleaned.includes('@Everyone'));
    assert.ok(!cleaned.includes('@Here'));
    assert.ok(!cleaned.includes('@hErE'));
  });

  test('interpolateMacro defensively handles null, undefined, and non-object context/options', () => {
    assert.equal(interpolateMacro('Hello {user} #{ticketNum}', null), 'Hello user #');
    assert.equal(interpolateMacro('Hello {user}', {}, null), 'Hello user');
    assert.equal(interpolateMacro('Hello {user}', null, null), 'Hello user');
    assert.equal(interpolateMacro('Hello {user}', 'invalid', 123), 'Hello user');
    assert.equal(interpolateMacro('Hello {user}', { ticket: null }), 'Hello user');
    assert.equal(interpolateMacro('Hello {user}', { staff: null }), 'Hello user');
    assert.equal(interpolateMacro(null), '');
    assert.equal(interpolateMacro(undefined), '');
    assert.equal(interpolateMacro(12345), '');
    assert.equal(interpolateMacro({}), '');
  });

  test('safeFormatDate formats correctly across platforms and rejects malformed/exotic inputs', () => {
    const dt = new Date('2026-10-16T15:00:00.000Z');
    const unix = Math.floor(dt.getTime() / 1000);

    // Discord platform
    assert.equal(safeFormatDate(dt, 'discord'), `<t:${unix}:f>`);
    assert.equal(safeFormatDate('2026-10-16T15:00:00.000Z', 'discord'), `<t:${unix}:f>`);
    assert.equal(safeFormatDate(dt.getTime(), 'discord'), `<t:${unix}:f>`);
    assert.equal(safeFormatDate(String(dt.getTime()), 'discord'), `<t:${unix}:f>`);

    // Plain platform
    assert.equal(safeFormatDate(dt, 'plain'), dt.toISOString());

    // Rejection of invalid inputs
    assert.equal(safeFormatDate(null), '');
    assert.equal(safeFormatDate(undefined), '');
    assert.equal(safeFormatDate(''), '');
    assert.equal(safeFormatDate(true), '');
    assert.equal(safeFormatDate(false), '');
    assert.equal(safeFormatDate([]), '');
    assert.equal(safeFormatDate({}), '');
    assert.equal(safeFormatDate('INVALID_DATE_STRING'), '');
    assert.equal(safeFormatDate(NaN), '');
    assert.equal(safeFormatDate(Infinity), '');
  });

  test('getFormFieldValue strictly prevents prototype method leakage and rejects functions', () => {
    const emptyForm = {};
    assert.equal(getFormFieldValue(emptyForm, 'toString'), '');
    assert.equal(getFormFieldValue(emptyForm, 'constructor'), '');
    assert.equal(getFormFieldValue(emptyForm, 'valueOf'), '');
    assert.equal(getFormFieldValue(emptyForm, '__proto__'), '');
    assert.equal(getFormFieldValue(emptyForm, 'prototype'), '');
    assert.equal(getFormFieldValue(emptyForm, 'hasOwnProperty'), '');
    assert.equal(getFormFieldValue(emptyForm, 'isPrototypeOf'), '');
    assert.equal(getFormFieldValue(emptyForm, 'propertyIsEnumerable'), '');

    // Function and symbol rejection
    const formWithFn = { evilFn: () => 'hack', evilObj: { label: 'X', value: () => 'hack' } };
    assert.equal(getFormFieldValue(formWithFn, 'evilFn'), '');
    assert.equal(getFormFieldValue(formWithFn, 'evilObj'), '');

    // Object.create(null) safe handling
    const nullProtoVal = Object.create(null);
    const formWithNullProto = {
      clean: nullProtoVal,
      structured: { label: 'Hostile', value: nullProtoVal },
    };
    assert.equal(getFormFieldValue(formWithNullProto, 'clean'), '');
    assert.equal(getFormFieldValue(formWithNullProto, 'structured'), '');

    // parseFormData JSON reviver filters dangerous keys
    const rawMalicious = JSON.stringify({
      __proto__: { injected: 'leak' },
      constructor: { name: 'Object' },
      prototype: { polluted: true },
      safeField: 'HelloSafe',
    });
    const parsed = parseFormData(rawMalicious);
    assert.equal(parsed.__proto__.injected, undefined);
    assert.equal(parsed.constructor, Object);
    assert.equal(parsed.safeField, 'HelloSafe');
  });
});
