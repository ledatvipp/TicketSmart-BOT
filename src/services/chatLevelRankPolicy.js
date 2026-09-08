/**
 * Shared deterministic ordering for Level Chat leaderboards and exact rank queries.
 * Keep these two helpers together so a future tie-break change cannot silently make
 * `/rank` disagree with `/leaderboard`.
 */
export function chatLevelRankOrderBy() {
  return [{ level: 'desc' }, { totalExperience: 'desc' }, { updatedAt: 'asc' }, { id: 'asc' }];
}

export function chatLevelAheadWhere(guildId, profile) {
  if (!profile) return null;
  return {
    guildId,
    OR: [
      { level: { gt: profile.level } },
      { level: profile.level, totalExperience: { gt: profile.totalExperience } },
      { level: profile.level, totalExperience: profile.totalExperience, updatedAt: { lt: profile.updatedAt } },
      { level: profile.level, totalExperience: profile.totalExperience, updatedAt: profile.updatedAt, id: { lt: profile.id } },
    ],
  };
}
