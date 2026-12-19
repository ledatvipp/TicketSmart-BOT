import { moderationCommandData, executeModerationCommand } from '../handlers/moderation-commands.js';
export const data = moderationCommandData('unban');
export const execute = (interaction) => executeModerationCommand('unban', interaction);

