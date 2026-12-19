import { moderationCommandData, executeModerationCommand } from '../handlers/moderation-commands.js';
export const data = moderationCommandData('deletemessage');
export const execute = (interaction) => executeModerationCommand('deletemessage', interaction);

