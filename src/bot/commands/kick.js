import { moderationCommandData, executeModerationCommand } from '../handlers/moderation-commands.js';
export const data = moderationCommandData('kick');
export const execute = (interaction) => executeModerationCommand('kick', interaction);

