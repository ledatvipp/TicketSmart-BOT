import { recordNativeEvent } from '../handlers/moderation-native.js';
export const name = 'guildMemberRemove';
export const once = false;
export async function execute(member) { await recordNativeEvent(member.guild, { eventId: `leave:${member.id}:${member.joinedTimestamp || 0}`, category: 'member-leave', userId: member.id, reason: 'Thành viên rời server' }); }
