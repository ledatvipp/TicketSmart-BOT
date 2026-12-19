import { moderationCommandData, executeModerationCommand } from '../handlers/moderation-commands.js';
export const data = moderationCommandData('clear');
export const execute = (interaction) => executeModerationCommand('clear', interaction);

