import { recordNativeEvent } from '../handlers/moderation-native.js';
import { handleMemberNicknameGuard } from '../handlers/nicknameGuardHandler.js';
import { handleImportantRoleGranted } from '../handlers/roleAuditNotifier.js';
export const name = 'guildMemberUpdate';
export const once = false;
export async function execute(before, after) {
  const added = [...after.roles.cache.keys()].filter((id) => !before.roles.cache.has(id));
  const removed = [...before.roles.cache.keys()].filter((id) => !after.roles.cache.has(id));
  if (added.length || removed.length) await recordNativeEvent(after.guild, { eventId: `roles:${after.id}:${Date.now()}:${added.join('-')}:${removed.join('-')}`.slice(0, 160), category: 'member-roles', userId: after.id, reason: `Thêm vai trò: ${added.join(', ') || 'không'}; Gỡ: ${removed.join(', ') || 'không'}` });
  await handleImportantRoleGranted(before, after, added);
  await handleMemberNicknameGuard(before, after);
}
