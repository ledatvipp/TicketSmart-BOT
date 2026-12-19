import { Events } from 'discord.js';
import { handleUserProfileNicknameGuard } from '../handlers/nicknameGuardHandler.js';

export const name = Events.UserUpdate;
export const once = false;

export async function execute(beforeUser, afterUser) {
  const client = afterUser?.client || beforeUser?.client;
  if (!client) return;
  await handleUserProfileNicknameGuard(client, beforeUser, afterUser);
}
