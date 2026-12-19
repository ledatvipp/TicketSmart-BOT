import { PermissionFlagsBits } from 'discord.js';
import { canReceiveTicketChannelAccess, isDiscordSnowflake } from './ticketAccessPolicy.js';

const STAFF_ALLOW = Object.freeze({
  ViewChannel: true,
  SendMessages: true,
  ReadMessageHistory: true,
  AttachFiles: true,
  ManageMessages: true,
});

const STAFF_DENY = Object.freeze({
  ViewChannel: false,
  SendMessages: null,
  ReadMessageHistory: null,
  AttachFiles: null,
  ManageMessages: null,
});

function alreadyMatches(overwrite, allow) {
  if (!overwrite) return false;
  if (allow) {
    return overwrite.allow?.has?.(PermissionFlagsBits.ViewChannel)
      && !overwrite.deny?.has?.(PermissionFlagsBits.ViewChannel);
  }
  return overwrite.deny?.has?.(PermissionFlagsBits.ViewChannel) === true;
}

/**
 * Reconcile member-level DB staff access for one ticket channel.
 * Member deny wins over role allow in Discord, preventing broad support roles
 * from bypassing per-option dashboard/API scope.
 */
export async function syncStaffMemberAccess({
  channel,
  staffRows,
  optionId,
  creatorId,
  reason = 'Sync ticket option access scope',
}) {
  if (!channel?.permissionOverwrites?.edit) return { changed: 0, failed: 0 };
  let changed = 0;
  let failed = 0;

  for (const staff of Array.isArray(staffRows) ? staffRows : []) {
    const discordId = String(staff?.discordId || '');
    if (!isDiscordSnowflake(discordId) || discordId === String(creatorId || '')) continue;
    const allow = canReceiveTicketChannelAccess(staff, optionId);
    const current = channel.permissionOverwrites.cache?.get?.(discordId);
    if (alreadyMatches(current, allow)) continue;
    try {
      await channel.permissionOverwrites.edit(discordId, allow ? STAFF_ALLOW : STAFF_DENY, { reason });
      changed += 1;
    } catch {
      failed += 1;
    }
  }

  return { changed, failed };
}
