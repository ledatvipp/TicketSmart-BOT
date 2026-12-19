import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Kiểm thử bằng source inspection + logic thuần không phụ thuộc discord.js ở máy local
const notifierPath = path.resolve('src/bot/handlers/roleAuditNotifier.js');
const eventPath = path.resolve('src/bot/events/guildMemberUpdate.js');

test('roleAuditNotifier khai báo đầy đủ nhóm role admin, mod, helper, police, staff, donator và routing người nhận 1207847957508915291 / 478386520076582914', () => {
  const src = fs.readFileSync(notifierPath, 'utf8');
  assert.match(src, /DEFAULT_ROLE_NOTIFY_USER_ID\s*=\s*'1207847957508915291'/);
  assert.match(src, /DEFAULT_ELEVATED_ROLE_NOTIFY_USER_IDS\s*=\s*Object\.freeze\(\['478386520076582914'\]\)/);
  assert.match(src, /resolveRoleNotifyRecipients/);
  assert.match(src, /1390328557066256464/); // ADMIN
  assert.match(src, /1581972253514670130/); // Mod
  assert.match(src, /1394968172003725395/); // Helper
  assert.match(src, /1395054439974436898/); // Police
  assert.match(src, /1424402088221212853/); // Support
  assert.match(src, /1391105199766114324/); // Đại gia
  assert.match(src, /1494364140376948899/); // MEMBERSHIP
  assert.match(src, /1390963723736186960/); // Boost iS7
  assert.match(src, /donator\|donate\|vip\|mvp\|dai gia\|membership\|ung ho\|booster/i);
  assert.match(src, /staff\|helper\|police\|support\|thu ky/i);
});

test('guildMemberUpdate gắn handleImportantRoleGranted khi có role mới được thêm', () => {
  const eventSrc = fs.readFileSync(eventPath, 'utf8');
  assert.match(eventSrc, /handleImportantRoleGranted/);
  assert.match(eventSrc, /await handleImportantRoleGranted\(before, after, added\)/);
});
