/** Pure Discord ticket-access helpers. No discord.js dependency so RBAC can be unit tested. */
export function isDiscordSnowflake(value) {
  return /^\d{15,22}$/.test(String(value || ''));
}

export function canReceiveTicketChannelAccess(staff, optionId) {
  if (!isDiscordSnowflake(staff?.discordId)) return false;
  if (staff?.allOptions === true) return true;
  const allowedIds = Array.isArray(staff?.allowedOptions)
    ? staff.allowedOptions.map(String).map((id) => id.trim()).filter(Boolean)
    : String(staff?.allowedOptions || '').split(',').map((id) => id.trim()).filter(Boolean);
  // API-safe staff payloads use allOptions=true for global access. An empty
  // list with allOptions=false intentionally means no option access.
  return allowedIds.includes(String(optionId));
}

export function splitTicketStaffAccess(staffRows, optionId, { creatorId = null } = {}) {
  const eligible = [];
  const denied = [];
  for (const staff of Array.isArray(staffRows) ? staffRows : []) {
    if (!isDiscordSnowflake(staff?.discordId)) continue;
    if (canReceiveTicketChannelAccess(staff, optionId)) eligible.push(staff);
    else if (String(staff.discordId) !== String(creatorId || '')) denied.push(staff);
  }
  return { eligible, denied };
}
