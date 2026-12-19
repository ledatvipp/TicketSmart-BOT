import { RANK_TIERS } from './chatLevelTiers.js';

const flags = { administrator: 8n, view: 1024n, send: 2048n, embed: 16384n, attach: 32768n, manageRoles: 268435456n };
const normalizeName = (value) => String(value).normalize('NFC').trim().toLocaleLowerCase('vi');

export function savedChatLevelPolicy(raw) {
  const value = raw === null || raw === undefined || raw === '' ? null : JSON.parse(raw);
  return { saved: value !== null, value: value ?? {} };
}

function permissionsFor(guildId, roles, assigned, channel = null, memberId = null) {
  let permissions = roles.filter((role) => role.id === guildId || assigned.includes(role.id))
    .reduce((result, role) => result | BigInt(role.permissions), 0n);
  if (permissions & flags.administrator) return null;
  if (!channel) return permissions;
  const overwrites = channel.permission_overwrites || [];
  const everyone = overwrites.find((row) => row.type === 0 && row.id === guildId);
  if (everyone) permissions = (permissions & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
  const matching = overwrites.filter((row) => row.type === 0 && assigned.includes(row.id));
  permissions &= ~matching.reduce((result, row) => result | BigInt(row.deny), 0n);
  permissions |= matching.reduce((result, row) => result | BigInt(row.allow), 0n);
  const member = overwrites.find((row) => row.type === 1 && row.id === memberId);
  if (member) permissions = (permissions & ~BigInt(member.deny)) | BigInt(member.allow);
  return permissions;
}

/** Pure dry-run plan: Discord identities and policy are supplied from verified REST reads. */
export function planChatLevelSetup({ guildId, roles, channels, botMember, verifiedRoleId, channelId,
  baseConfig, existing = false, financialServiceReady = false }) {
  const verified = roles.find((role) => role.id === verifiedRoleId && !role.managed && role.id !== guildId);
  if (!verified) throw new Error('Verified role does not exist or is managed');
  const channel = channels.find((row) => row.id === channelId && row.type === 0);
  if (!channel) throw new Error('Choose an existing guild text channel');
  const botPermissions = permissionsFor(guildId, roles, botMember.roles);
  if (botPermissions !== null && !(botPermissions & flags.manageRoles)) throw new Error('Bot lacks ManageRoles');
  const botChannel = permissionsFor(guildId, roles, botMember.roles, channel, botMember.user.id);
  const memberChannel = permissionsFor(guildId, roles, [verifiedRoleId], channel);
  if (memberChannel !== null && (memberChannel & (flags.view | flags.send)) !== (flags.view | flags.send)) {
    throw new Error('Verified members cannot view and chat in this channel');
  }
  const needed = flags.view | flags.send | flags.embed | flags.attach;
  if (botChannel !== null && (botChannel & needed) !== needed) throw new Error('Bot cannot send cards in this channel');
  const highest = Math.max(0, ...roles.filter((role) => botMember.roles.includes(role.id)).map((role) => role.position));
  const grantsChannelAccess = (roleId) => channels.some((item) => (item.permission_overwrites || [])
    .some((overwrite) => overwrite.type === 0 && overwrite.id === roleId && BigInt(overwrite.allow) !== 0n));
  const configured = baseConfig.levelRoles || [];
  for (const item of configured) {
    const role = roles.find((row) => row.id === item.roleId);
    if (!role || role.managed || role.position >= highest) throw new Error('An existing level role cannot be managed by this bot');
    if (grantsChannelAccess(role.id)) throw new Error('An existing level role grants channel access; review policy explicitly');
  }
  const tierRoles = RANK_TIERS.map((tier) => {
    const minLevel = Math.max(1, tier.minLevel);
    const current = configured.find((row) => row.minLevel === minLevel);
    if (current) return { minLevel, roleId: current.roleId, action: 'preserve', name: roles.find((row) => row.id === current.roleId).name };
    const name = `Level • ${tier.name}`;
    const candidates = roles.filter((role) => [normalizeName(name), normalizeName(tier.name)].includes(normalizeName(role.name)));
    if (candidates.length > 1) throw new Error(`Ambiguous existing tier role: ${tier.name}`);
    const candidate = candidates[0];
    if (candidate && (candidate.managed || BigInt(candidate.permissions) !== 0n || candidate.position >= highest
        || grantsChannelAccess(candidate.id))) {
      throw new Error(`Existing tier role is privileged or outside bot hierarchy: ${tier.name}`);
    }
    return { minLevel, name, color: parseInt(tier.color.slice(1), 16), permissions: '0',
      roleId: candidate?.id || null, action: candidate ? 'reuse' : 'create' };
  });
  const config = { ...baseConfig, enabled: true, imageEnabled: true,
    requiredVerifiedRoleIds: existing && baseConfig.requiredVerifiedRoleIds.length ? baseConfig.requiredVerifiedRoleIds : [verifiedRoleId],
    allowedChannelIds: existing && baseConfig.allowedChannelIds.length ? baseConfig.allowedChannelIds : [channelId],
    announcementChannelId: baseConfig.announcementChannelId || channelId };
  if (!existing && !financialServiceReady) {
    config.rewardSpins = 0;
    config.rewardMilestones = [];
  }
  return { guildId, channelId, verifiedRoleId, tierRoles, config,
    financialRewards: financialServiceReady ? 'preserved' : existing ? 'existing policy preserved' : 'disabled until Minecraft authority is configured' };
}

export function resolveSetupRoles(plan, createdRoles) {
  const levelRoles = [...plan.config.levelRoles];
  for (const tier of plan.tierRoles) {
    const roleId = tier.roleId || createdRoles.find((row) => row.name === tier.name)?.id;
    if (!roleId) throw new Error(`Missing created role: ${tier.name}`);
    if (!levelRoles.some((row) => row.minLevel === tier.minLevel)) levelRoles.push({ minLevel: tier.minLevel, roleId });
  }
  return { ...plan.config, levelRoles };
}
