import { moderationCommandData, executeModerationCommand } from '../handlers/moderation-commands.js';
export const data = moderationCommandData('warnings');
export const execute = (interaction) => executeModerationCommand('warnings', interaction);

