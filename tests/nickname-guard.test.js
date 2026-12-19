import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MODERATION_DEFAULTS, normalizeModerationConfig } from '../src/moderation/config.js';
import {
  evaluateSingleIdentityName,
  inspectMemberIdentity,
  resolveSafeFallbackNickname,
} from '../src/moderation/nicknameGuard.js';

test('chặn chuẩn xác các tên giả danh Staff / Quản trị và các biến thể lách luật', () => {
  const shouldBlock = [
    'ADMIN',
    'ADMIN server',
    'HELPER',
    'POLICE',
    'QUẢN LÝ',
    'Quản Lý IS7MC',
    'quan ly server',
    'BoAdmin',
    'Admin123',
    'justafooladmin',
    '[HELPER] Tuấn',
    'Owner IS7',
    'Staff iS7mc',
    'BQT Server',
    'Chủ Server',
    'Giám Sát Viên',
    'Tuần Tra',
    'Thư Ký',
    'Moderator',
    'GameMaster',
    // Lách bằng ký tự giãn cách, fullwidth, small caps, homoglyph, zero-width, leetspeak
    'A D M I N',
    'H.E.L.P.E.R',
    'P_O_L_I_C_E',
    'ＡＤＭＩＮ',
    'ᴀᴅᴍɪɴ',
    'ʜᴇʟᴘᴇʀ',
    'Аdmin', // Cyrillic А
    'Неlper', // Cyrillic Н, е
    '@dm1n',
    'H3LP3R',
    'p0l1c3',
    'Adm\u200Bin',
    // Viết tắt khi đứng tách biệt / gắn ngoặc / ngữ cảnh server
    'AD',
    '[AD] Nam',
    'Ad Server',
    'Mod SV',
    '[GM] Hùng',
    'IS7MC Network',
    'iS7mc Bot',
  ];

  for (const name of shouldBlock) {
    const res = evaluateSingleIdentityName(name);
    assert.equal(res.blocked, true, `Kỳ vọng chặn "${name}" nhưng lại cho qua`);
  }
});

test('không nhận nhầm các tên người chơi hợp lệ và không chặn Support/Dev theo cấu hình', () => {
  const shouldAllow = [
    'Badmanshot',
    'badmanshot_27646',
    'ShadowVN',
    'ModernMC',
    'Modpack123',
    'ModelPro',
    'SangGM',
    'Ttcgm',
    'tgm.ngao',
    'sharkvngm',
    'PhosphorusDev',
    'Dev',
    'DeveloperVN',
    'Support',
    'IS7 Support',
    'CrazyVietMC',
    'TuanMC_01',
    'BadmintonPro',
    'Admirable',
    'UnknownPlayer',
    'CrownKing',
  ];

  for (const name of shouldAllow) {
    const res = evaluateSingleIdentityName(name);
    assert.equal(res.blocked, false, `Bị chặn nhầm tên hợp lệ "${name}" (${res.ruleId}: ${res.reason})`);
  }
});

test('hỗ trợ blockedNameTerms và allowedNameTerms tùy chỉnh trong config', () => {
  assert.equal(
    evaluateSingleIdentityName('Cố Vấn VIP', { blockedNameTerms: ['co van'] }).blocked,
    true,
  );
  assert.equal(
    evaluateSingleIdentityName('AdminCuteTest', { allowedNameTerms: ['admincutetest'] }).blocked,
    false,
  );
});

test('inspectMemberIdentity và resolveSafeFallbackNickname xử lý đúng xóa tên & Thành viên #1234', () => {
  // 1. User tự đổi nick sang "ADMIN" trong khi nick cũ là "TuanMC" và profile sạch -> hoàn tác về "TuanMC"
  assert.equal(
    resolveSafeFallbackNickname({
      userId: '150000000000001234',
      beforeNickname: 'TuanMC',
      globalName: 'Tuấn',
      username: 'tuanmc',
    }),
    'TuanMC',
  );

  // 2. User chưa từng có nick (null) đổi sang "ADMIN server", trong khi globalName & username sạch -> xóa nickname (null)
  assert.equal(
    resolveSafeFallbackNickname({
      userId: '150000000000001234',
      beforeNickname: null,
      globalName: 'Tuấn',
      username: 'tuanmc',
    }),
    null,
  );

  // 3. User có globalName vi phạm ("ADMIN WEB SECH") & không đặt nick -> phải ép sang "Thành viên #1234"
  const profileCheck = inspectMemberIdentity({
    nickname: null,
    globalName: 'ADMIN WEB SECH',
    username: 'normaluser',
  });
  assert.equal(profileCheck.blocked, true);
  assert.equal(profileCheck.activeField, 'globalName');

  assert.equal(
    resolveSafeFallbackNickname({
      userId: '1257231323941041234',
      beforeNickname: null,
      globalName: 'ADMIN WEB SECH',
      username: 'normaluser',
    }),
    'Thành viên #1234',
  );

  // 4. globalName sạch override được username cũ dù username cũ có chữ admin -> xóa nick về null (hiển thị globalName sạch)
  assert.equal(
    resolveSafeFallbackNickname({
      userId: '1109444487668831234',
      beforeNickname: 'ADMIN',
      globalName: 'Minh Khôi',
      username: 'justafooladmin',
    }),
    null,
  );
});

test('normalizeModerationConfig chuẩn hóa đầy đủ tùy chọn anti-impersonation', () => {
  assert.equal(MODERATION_DEFAULTS.antiImpersonationEnabled, true);
  assert.equal(MODERATION_DEFAULTS.antiImpersonationNotifyUser, true);
  assert.equal(MODERATION_DEFAULTS.impersonationFallbackPrefix, 'Thành viên');

  const cfg = normalizeModerationConfig({
    antiImpersonationEnabled: false,
    antiImpersonationNotifyUser: 'invalid',
    impersonationFallbackPrefix: '  Player  ',
    blockedNameTerms: ['  VIP Admin  ', 'a', 'vip admin'],
    allowedNameTerms: ['AdminGaming', ''],
  });
  assert.equal(cfg.antiImpersonationEnabled, false);
  assert.equal(cfg.antiImpersonationNotifyUser, true);
  assert.equal(cfg.impersonationFallbackPrefix, 'Player');
  assert.deepEqual(cfg.blockedNameTerms, ['vip admin']);
  assert.deepEqual(cfg.allowedNameTerms, ['admingaming']);
});

test('gắn đầy đủ handler vào events guildMemberUpdate, guildMemberAdd, userUpdate và lệnh watchdog', () => {
  const memberUpdateSrc = readFileSync(new URL('../src/bot/events/guildMemberUpdate.js', import.meta.url), 'utf8');
  const memberAddSrc = readFileSync(new URL('../src/bot/events/guildMemberAdd.js', import.meta.url), 'utf8');
  const userUpdateSrc = readFileSync(new URL('../src/bot/events/userUpdate.js', import.meta.url), 'utf8');
  const watchdogSrc = readFileSync(new URL('../src/bot/commands/watchdog.js', import.meta.url), 'utf8');

  assert.match(memberUpdateSrc, /handleMemberNicknameGuard/);
  assert.match(memberAddSrc, /handleMemberJoinNicknameGuard/);
  assert.match(userUpdateSrc, /handleUserProfileNicknameGuard/);
  assert.match(watchdogSrc, /\.setName\('nickname'\)/);
});
