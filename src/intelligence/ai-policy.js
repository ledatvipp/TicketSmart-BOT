// Missing policy values fail closed during upgrades and before config is loaded.
export const isAdminAiOnly = (config = {}) => config?.aiAdminOnly !== false;

const playerPurposes = new Set(['answer', 'classifier', 'triage', 'chat', 'support', 'learning', 'moderation', 'ticket-answer', 'ticket-triage']);
export function assertCompletionPolicy(config, purpose) {
  if (isAdminAiOnly(config) && playerPurposes.has(purpose)) {
    throw Object.assign(new Error('AI chỉ phục vụ tác vụ quản trị đã được yêu cầu.'), { code: 'AI_ADMIN_ONLY' });
  }
}
