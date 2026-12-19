import { moderationCommandData, executeModerationCommand } from '../handlers/moderation-commands.js';
export const data = moderationCommandData('warn');
export const execute = (interaction) => executeModerationCommand('warn', interaction);

