import { recordNativeEvent } from '../handlers/moderation-native.js';
import { handleMemberJoinNicknameGuard } from '../handlers/nicknameGuardHandler.js';
export const name = 'guildMemberAdd';
export const once = false;
export async function execute(member) {
  await recordNativeEvent(member.guild, { eventId: `join:${member.id}:${member.joinedTimestamp}`, category: 'member-join', userId: member.id, reason: 'Thành viên tham gia server' });
  await handleMemberJoinNicknameGuard(member);
}
