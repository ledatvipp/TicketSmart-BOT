-- Hệ thống Sao lưu & Khôi phục (Guild + Bot) & Lá chắn Anti-Nuke

-- CreateTable: SystemBackup
CREATE TABLE "SystemBackup" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "guildId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'FULL',
    "trigger" TEXT NOT NULL DEFAULT 'MANUAL',
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "checksum" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL DEFAULT 0,
    "summary" TEXT NOT NULL DEFAULT '{}',
    "payload" TEXT NOT NULL DEFAULT '{}',
    "sqliteFilePath" TEXT,
    "creatorId" TEXT NOT NULL,
    "creatorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable: BackupRestoreLog
CREATE TABLE "BackupRestoreLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "backupId" TEXT,
    "guildId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'FULL',
    "mode" TEXT NOT NULL DEFAULT 'SAFE_MERGE',
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "preBackupId" TEXT,
    "remappedIds" TEXT NOT NULL DEFAULT '{}',
    "report" TEXT NOT NULL DEFAULT '{}',
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" DATETIME,
    CONSTRAINT "BackupRestoreLog_backupId_fkey" FOREIGN KEY ("backupId") REFERENCES "SystemBackup" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable: BackupPolicy
CREATE TABLE "BackupPolicy" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'global',
    "guildId" TEXT NOT NULL,
    "autoBackupEnabled" BOOLEAN NOT NULL DEFAULT true,
    "intervalHours" INTEGER NOT NULL DEFAULT 24,
    "retentionCount" INTEGER NOT NULL DEFAULT 15,
    "includeSqliteSnapshot" BOOLEAN NOT NULL DEFAULT true,
    "preRestoreSnapshot" BOOLEAN NOT NULL DEFAULT true,
    "antiNukeEnabled" BOOLEAN NOT NULL DEFAULT true,
    "antiNukeMaxChannelDelete" INTEGER NOT NULL DEFAULT 3,
    "antiNukeMaxRoleDelete" INTEGER NOT NULL DEFAULT 3,
    "antiNukeMaxBanKick" INTEGER NOT NULL DEFAULT 5,
    "antiNukeWindowSeconds" INTEGER NOT NULL DEFAULT 30,
    "antiNukeAction" TEXT NOT NULL DEFAULT 'QUARANTINE',
    "whitelistedUserIds" TEXT NOT NULL DEFAULT '[]',
    "alertChannelId" TEXT,
    "lastAutoBackupAt" DATETIME,
    "nextAutoBackupAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "SystemBackup_guildId_kind_createdAt_idx" ON "SystemBackup"("guildId", "kind", "createdAt");
CREATE INDEX "SystemBackup_pinned_createdAt_idx" ON "SystemBackup"("pinned", "createdAt");
CREATE INDEX "SystemBackup_trigger_createdAt_idx" ON "SystemBackup"("trigger", "createdAt");

-- CreateIndex
CREATE INDEX "BackupRestoreLog_guildId_createdAt_idx" ON "BackupRestoreLog"("guildId", "createdAt");
CREATE INDEX "BackupRestoreLog_backupId_idx" ON "BackupRestoreLog"("backupId");

-- CreateIndex
CREATE UNIQUE INDEX "BackupPolicy_guildId_key" ON "BackupPolicy"("guildId");
