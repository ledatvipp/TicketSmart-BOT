import { moderationCommandData, executeModerationCommand } from '../handlers/moderation-commands.js';
export const data = moderationCommandData('mute');
export const execute = (interaction) => executeModerationCommand('mute', interaction);

