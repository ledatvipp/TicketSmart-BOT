-- CreateTable
CREATE TABLE IF NOT EXISTS "ModBlacklistEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "guildId" TEXT NOT NULL DEFAULT 'global',
    "name" TEXT NOT NULL,
    "aliases" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL DEFAULT 'HACK_CLIENT',
    "status" TEXT NOT NULL DEFAULT 'BANNED',
    "reason" TEXT NOT NULL,
    "punishment" TEXT NOT NULL DEFAULT 'Ban 1–3 ngày tùy bằng chứng và mức độ.',
    "createdBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ModBlacklistPanel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "guildId" TEXT NOT NULL,
    "brandTitle" TEXT NOT NULL DEFAULT '🛡️ LMANBER • MOD BLACKLIST',
    "headerSubtitle" TEXT NOT NULL DEFAULT 'DANH SÁCH MOD / CLIENT',
    "policyBanSummary" TEXT NOT NULL DEFAULT 'Ban 1–3 ngày tùy trường hợp và bằng chứng.',
    "policyNote" TEXT NOT NULL DEFAULT 'Không tự động ban; nếu tên mod chưa có, hỏi Staff.',
    "footerBrand" TEXT NOT NULL DEFAULT 'LMANBER',
    "accentColor" INTEGER NOT NULL DEFAULT 5793266,
    "rulesContent" TEXT NOT NULL DEFAULT '',
    "discordChannelId" TEXT,
    "discordMessageId" TEXT,
    "lastPublishedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ModBlacklistEntry_guildId_name_key" ON "ModBlacklistEntry"("guildId", "name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ModBlacklistEntry_guildId_status_category_idx" ON "ModBlacklistEntry"("guildId", "status", "category");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ModBlacklistPanel_guildId_key" ON "ModBlacklistPanel"("guildId");
