import { DEFAULT_CLUSTERS } from './clusterCatalog.js';

function aliasesValue(cluster) {
  return Array.isArray(cluster.aliases) ? cluster.aliases.join(',') : String(cluster.aliases || '');
}

function createData(cluster) {
  return {
    key: cluster.key,
    name: cluster.name,
    emoji: cluster.emoji,
    color: cluster.color,
    discordCategoryId: cluster.discordCategoryId || null,
    aliases: aliasesValue(cluster),
    description: cluster.description,
    supportChannelIds: '',
    staffRoleIds: '',
    sortOrder: cluster.sortOrder,
    isActive: true,
  };
}

function optionSupportsCluster(option, key) {
  const scope = String(option?.clusterKeys || '*').split(',').map((item) => item.trim()).filter(Boolean);
  return !scope.length || scope.includes('*') || scope.includes(key);
}

export async function ensureDefaultClusters(prisma) {
  const rows = await prisma.cluster.findMany({ select: { key: true, defaultOptionId: true, discordCategoryId: true } });
  const existing = new Set(rows.map((item) => item.key));
  const defaultByKey = new Map(DEFAULT_CLUSTERS.map((item) => [item.key, item]));
  const defaultOptions = await prisma.option.findMany({
    where: { isActive: true, name: 'Hỗ Trợ Chung' },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, clusterKeys: true },
  });
  const defaultOptionFor = (key) => defaultOptions.find((option) => optionSupportsCluster(option, key)) || null;
  let created = 0;
  for (const cluster of DEFAULT_CLUSTERS) {
    if (existing.has(cluster.key)) continue;
    await prisma.cluster.create({ data: { ...createData(cluster), defaultOptionId: defaultOptionFor(cluster.key)?.id || null } });
    created += 1;
  }
  for (const cluster of rows) {
    const patch = {};
    if (!cluster.defaultOptionId) {
      const option = defaultOptionFor(cluster.key);
      if (option) patch.defaultOptionId = option.id;
    }
    const fallbackCatId = defaultByKey.get(cluster.key)?.discordCategoryId;
    if (!cluster.discordCategoryId && fallbackCatId) {
      patch.discordCategoryId = fallbackCatId;
    }
    if (Object.keys(patch).length > 0) {
      await prisma.cluster.update({ where: { key: cluster.key }, data: patch });
    }
  }
  return { total: DEFAULT_CLUSTERS.length, created };
}
