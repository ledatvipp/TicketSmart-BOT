import { moderationCommandData, executeModerationCommand } from '../handlers/moderation-commands.js';
export const data = moderationCommandData('ban');
export const execute = (interaction) => executeModerationCommand('ban', interaction);

