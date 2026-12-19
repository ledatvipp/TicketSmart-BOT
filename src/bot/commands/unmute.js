import { moderationCommandData, executeModerationCommand } from '../handlers/moderation-commands.js';
export const data = moderationCommandData('unmute');
export const execute = (interaction) => executeModerationCommand('unmute', interaction);

