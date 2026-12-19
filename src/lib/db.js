// Prisma client singleton với SQLite WAL mode tối ưu & tự động thu hồi dung lượng
import { statSync } from 'fs'
import { resolve } from 'path'
import { PrismaClient } from '../generated/client/index.js'
import { isCasualOrBanterQuestion, isCasualOrBanterAnswer } from '../smartlearn/smartLearnQualityGate.js'

const prisma = new PrismaClient()

function resolveSqliteDbFilePath() {
  const rawUrl = String(process.env.DATABASE_URL || 'file:./prisma/dev.db').trim()
  if (!rawUrl.startsWith('file:')) return null
  const filePart = rawUrl.slice('file:'.length).split('?')[0]
  if (!filePart || filePart === ':memory:') return null
  return resolve(process.cwd(), 'prisma', filePart.replace(/^\.\/prisma\//, './'))
}

function buildSingleConnectionUrl(rawUrl = process.env.DATABASE_URL) {
  const trimmed = String(rawUrl || '').trim()
  if (!trimmed.startsWith('file:')) return null
  const [pathPart, queryPart = ''] = trimmed.split('?')
  const filePart = pathPart.slice('file:'.length)
  if (!filePart || filePart === ':memory:') return null
  const params = new URLSearchParams(queryPart)
  params.delete('connection_limit')
  params.delete('pool_timeout')
  params.set('connection_limit', '1')
  params.set('pool_timeout', '60')
  return `${pathPart}?${params.toString()}`
}

// Khởi tạo SQLite WAL mode — dùng $queryRawUnsafe vì một số PRAGMA trả về kết quả
async function initDb() {
  await prisma.$connect()

  // Các PRAGMA dùng $queryRawUnsafe để handle cả có/không có return value
  await prisma.$queryRawUnsafe('PRAGMA journal_mode=WAL')           // đọc/ghi đồng thời
  await prisma.$queryRawUnsafe('PRAGMA synchronous=NORMAL')         // giảm fsync, nhanh hơn 2-3x
  await prisma.$queryRawUnsafe('PRAGMA busy_timeout=8000')          // retry 8s khi tải cao thay vì lỗi SQLITE_BUSY
  await prisma.$queryRawUnsafe('PRAGMA wal_autocheckpoint=1000')    // tự checkpoint mỗi ~4MB WAL
  await prisma.$queryRawUnsafe('PRAGMA journal_size_limit=67108864')// giới hạn file -wal tối đa 64MB sau checkpoint
  await prisma.$queryRawUnsafe('PRAGMA cache_size=-65536')          // cache 64MB RAM
  await prisma.$queryRawUnsafe('PRAGMA temp_store=MEMORY')          // temp trong RAM
  await prisma.$queryRawUnsafe('PRAGMA mmap_size=268435456')        // memory-map 256MB
  await prisma.$queryRawUnsafe('PRAGMA auto_vacuum=INCREMENTAL')    // cho phép thu hồi trang trống không khóa DB

  // Tự động khởi tạo các bảng tính năng mới (Suggestion & Giftcode) nếu DB hiện tại chưa chạy migrate
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Suggestion" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "guildId" TEXT NOT NULL,
      "type" TEXT NOT NULL DEFAULT 'SUGGESTION',
      "cluster" TEXT NOT NULL DEFAULT 'Toàn Server',
      "title" TEXT NOT NULL,
      "content" TEXT NOT NULL,
      "authorId" TEXT NOT NULL,
      "authorName" TEXT NOT NULL,
      "authorAvatar" TEXT,
      "minecraftName" TEXT,
      "status" TEXT NOT NULL DEFAULT 'PENDING',
      "upvotes" INTEGER NOT NULL DEFAULT 0,
      "downvotes" INTEGER NOT NULL DEFAULT 0,
      "rewardExperience" INTEGER NOT NULL DEFAULT 0,
      "rewardSpins" INTEGER NOT NULL DEFAULT 0,
      "rewardNote" TEXT,
      "adminNote" TEXT,
      "reviewerId" TEXT,
      "reviewerName" TEXT,
      "reviewedAt" DATETIME,
      "discordChannelId" TEXT,
      "discordMessageId" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "SuggestionVote" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "suggestionId" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "userName" TEXT,
      "voteType" TEXT NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "SuggestionVote_suggestionId_fkey" FOREIGN KEY ("suggestionId") REFERENCES "Suggestion" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Giftcode" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "guildId" TEXT NOT NULL,
      "code" TEXT NOT NULL,
      "title" TEXT NOT NULL,
      "description" TEXT,
      "cluster" TEXT NOT NULL DEFAULT 'Toàn Server',
      "maxUses" INTEGER NOT NULL DEFAULT 50,
      "usedCount" INTEGER NOT NULL DEFAULT 0,
      "rewardExperience" INTEGER NOT NULL DEFAULT 100,
      "rewardSpins" INTEGER NOT NULL DEFAULT 0,
      "rewardCommand" TEXT,
      "requiredRoleId" TEXT,
      "minChatLevel" INTEGER NOT NULL DEFAULT 0,
      "expiresAt" DATETIME,
      "status" TEXT NOT NULL DEFAULT 'ACTIVE',
      "discordChannelId" TEXT,
      "discordMessageId" TEXT,
      "creatorId" TEXT NOT NULL,
      "creatorName" TEXT NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "GiftcodeRedemption" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "giftcodeId" TEXT NOT NULL,
      "guildId" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "userName" TEXT NOT NULL,
      "minecraftName" TEXT NOT NULL,
      "awardedExperience" INTEGER NOT NULL DEFAULT 0,
      "awardedSpins" INTEGER NOT NULL DEFAULT 0,
      "redeemedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "GiftcodeRedemption_giftcodeId_fkey" FOREIGN KEY ("giftcodeId") REFERENCES "Giftcode" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "SuggestionVote_suggestionId_userId_key" ON "SuggestionVote"("suggestionId", "userId")`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "Giftcode_code_key" ON "Giftcode"("code")`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "GiftcodeRedemption_giftcodeId_userId_key" ON "GiftcodeRedemption"("giftcodeId", "userId")`)

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Giveaway" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "guildId" TEXT NOT NULL,
      "title" TEXT NOT NULL,
      "description" TEXT,
      "cluster" TEXT NOT NULL DEFAULT 'Toàn Server',
      "winnerCount" INTEGER NOT NULL DEFAULT 1,
      "entriesCount" INTEGER NOT NULL DEFAULT 0,
      "rewardExperience" INTEGER NOT NULL DEFAULT 0,
      "rewardSpins" INTEGER NOT NULL DEFAULT 0,
      "requiredRoleId" TEXT,
      "minChatLevel" INTEGER NOT NULL DEFAULT 0,
      "bannerUrl" TEXT,
      "endsAt" DATETIME NOT NULL,
      "endedAt" DATETIME,
      "status" TEXT NOT NULL DEFAULT 'ACTIVE',
      "winnerIds" TEXT NOT NULL DEFAULT '[]',
      "winnerNames" TEXT NOT NULL DEFAULT '[]',
      "discordChannelId" TEXT,
      "discordMessageId" TEXT,
      "hostId" TEXT NOT NULL,
      "hostName" TEXT NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL
    )
  `)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "GiveawayEntry" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "giveawayId" TEXT NOT NULL,
      "guildId" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "userName" TEXT NOT NULL,
      "isWinner" BOOLEAN NOT NULL DEFAULT false,
      "enteredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "GiveawayEntry_giveawayId_fkey" FOREIGN KEY ("giveawayId") REFERENCES "Giveaway" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "GiveawayEntry_giveawayId_userId_key" ON "GiveawayEntry"("giveawayId", "userId")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Giveaway_status_endsAt_idx" ON "Giveaway"("status", "endsAt")`)

  await prisma.$executeRawUnsafe(`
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
    )
  `)
  await prisma.$executeRawUnsafe(`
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
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "ModBlacklistEntry_guildId_name_key" ON "ModBlacklistEntry"("guildId", "name")`)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ModBlacklistEntry_guildId_status_category_idx" ON "ModBlacklistEntry"("guildId", "status", "category")`)
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "ModBlacklistPanel_guildId_key" ON "ModBlacklistPanel"("guildId")`)

  // Tự động đồng bộ các cột & bảng Thư ký AI Voice cho Meeting nếu DB hiện tại chưa chạy migrate
  try {
    const meetingCols = await prisma.$queryRawUnsafe(`PRAGMA table_info("Meeting")`)
    const colNames = new Set((Array.isArray(meetingCols) ? meetingCols : []).map((c) => c.name))
    const alterSpecs = [
      ['recordVoice', 'ALTER TABLE "Meeting" ADD COLUMN "recordVoice" BOOLEAN NOT NULL DEFAULT true'],
      ['penaltiesFinalized', 'ALTER TABLE "Meeting" ADD COLUMN "penaltiesFinalized" BOOLEAN NOT NULL DEFAULT false'],
      ['recordingStatus', `ALTER TABLE "Meeting" ADD COLUMN "recordingStatus" TEXT NOT NULL DEFAULT 'IDLE'`],
      ['startedAt', 'ALTER TABLE "Meeting" ADD COLUMN "startedAt" DATETIME'],
      ['endedAt', 'ALTER TABLE "Meeting" ADD COLUMN "endedAt" DATETIME'],
      ['summaryMessageId', 'ALTER TABLE "Meeting" ADD COLUMN "summaryMessageId" TEXT'],
      ['transcriptText', 'ALTER TABLE "Meeting" ADD COLUMN "transcriptText" TEXT'],
    ]
    for (const [col, sql] of alterSpecs) {
      if (colNames.size > 0 && !colNames.has(col)) {
        await prisma.$executeRawUnsafe(sql).catch(() => {})
      }
    }
  } catch {}

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "MeetingTranscriptSegment" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "meetingId" TEXT NOT NULL,
      "speakerId" TEXT NOT NULL,
      "speakerName" TEXT NOT NULL,
      "content" TEXT NOT NULL,
      "durationMs" INTEGER NOT NULL DEFAULT 0,
      "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "MeetingTranscriptSegment_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )
  `)
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "MeetingTranscriptSegment_meetingId_startedAt_idx" ON "MeetingTranscriptSegment"("meetingId", "startedAt")`)

  // Các chỉ mục tăng tốc dọn dẹp định kỳ (Housekeeping) & truy vấn khi DB lớn
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "BotActionDelivery_status_createdAt_idx" ON "BotActionDelivery"("status", "createdAt")`).catch(() => {})
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "WebhookDelivery_status_createdAt_idx" ON "WebhookDelivery"("status", "createdAt")`).catch(() => {})
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ChatGameRound_status_closedAt_idx" ON "ChatGameRound"("status", "closedAt")`).catch(() => {})
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ChatGameAnswerAttempt_createdAt_idx" ON "ChatGameAnswerAttempt"("createdAt")`).catch(() => {})
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ChatLevelRewardGrant_status_updatedAt_idx" ON "ChatLevelRewardGrant"("status", "updatedAt")`).catch(() => {})
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ModerationCase_status_createdAt_idx" ON "ModerationCase"("status", "createdAt")`).catch(() => {})

  // Tự động lọc bỏ các KnowledgeCandidate đùa cợt/tán gẫu cũ còn tồn đọng ở trạng thái chờ duyệt
  try {
    const openCandidates = await prisma.knowledgeCandidate.findMany({
      where: { status: { in: ['PENDING', 'NEEDS_ADMIN'] } },
      select: { id: true, question: true, proposedAnswer: true },
    })
    const badIds = openCandidates
      .filter((c) => isCasualOrBanterQuestion(c.question) || (c.proposedAnswer && isCasualOrBanterAnswer(c.proposedAnswer)))
      .map((c) => c.id)
    if (badIds.length > 0) {
      await prisma.knowledgeCandidate.updateMany({
        where: { id: { in: badIds } },
        data: { status: 'REJECTED' },
      })
      console.log(`🧹 SmartLearn: Đã tự động loại bỏ ${badIds.length} candidate tán gẫu/đùa cợt cũ`)
    }
  } catch {}

  console.log('✅ Database ready (SQLite WAL mode + Auto-Checkpoint & Indexes)')
}

function safeFileSizeMb(filePath) {
  if (!filePath) return 0
  try {
    return Number((statSync(filePath).size / (1024 * 1024)).toFixed(2))
  } catch {
    return 0
  }
}

function getDatabaseStorageStats() {
  const dbPath = resolveSqliteDbFilePath()
  const dbSizeMb = safeFileSizeMb(dbPath)
  const walSizeMb = safeFileSizeMb(dbPath ? `${dbPath}-wal` : null)
  const totalSizeMb = Number((dbSizeMb + walSizeMb).toFixed(2))
  const highWatermarkMb = Math.max(50, Number(process.env.DB_HIGH_WATERMARK_MB) || 250)
  return {
    dbPath,
    dbSizeMb,
    walSizeMb,
    totalSizeMb,
    highWatermarkMb,
    isHighPressure: totalSizeMb >= highWatermarkMb || walSizeMb >= 48,
  }
}

async function optimizeAndCheckpointDb({ aggressive = false, forceVacuum = false, db = prisma } = {}) {
  const statsBefore = getDatabaseStorageStats()
  try {
    const [autoVacRows, freeRows, pageRows] = await Promise.all([
      db.$queryRawUnsafe('PRAGMA auto_vacuum').catch(() => []),
      db.$queryRawUnsafe('PRAGMA freelist_count').catch(() => []),
      db.$queryRawUnsafe('PRAGMA page_size').catch(() => []),
    ])
    const autoVacuum = Number(autoVacRows?.[0]?.auto_vacuum ?? 0)
    const freelistCount = Number(freeRows?.[0]?.freelist_count ?? 0)
    const pageSize = Number(pageRows?.[0]?.page_size ?? 4096) || 4096
    const freelistMb = Number(((freelistCount * pageSize) / (1024 * 1024)).toFixed(2))

    const shouldFullVacuum = Boolean(
      forceVacuum
      || (
        process.env.NODE_ENV !== 'test'
        && statsBefore.dbPath
        && (
          (autoVacuum === 0 && (statsBefore.dbSizeMb >= 32 || freelistMb >= 8))
          || (aggressive && freelistMb >= 64)
        )
      )
    )

    if (shouldFullVacuum) {
      const singleConnUrl = buildSingleConnectionUrl(process.env.DATABASE_URL)
      const maintDb = singleConnUrl
        ? new PrismaClient({ datasources: { db: { url: singleConnUrl } } })
        : db
      const isDedicated = maintDb !== db
      try {
        if (isDedicated) await maintDb.$connect()
        await maintDb.$queryRawUnsafe('PRAGMA busy_timeout=30000')
        await maintDb.$queryRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)')
        await maintDb.$queryRawUnsafe('PRAGMA auto_vacuum=INCREMENTAL')
        await maintDb.$executeRawUnsafe('VACUUM')
        await maintDb.$queryRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)')
        const statsAfterVacuum = getDatabaseStorageStats()
        console.log(
          `🗜️ [SQLite] Đã nén dữ liệu & kích hoạt INCREMENTAL auto_vacuum: ${statsBefore.dbSizeMb}MB -> ${statsAfterVacuum.dbSizeMb}MB (trước đó trống ${freelistMb}MB)`
        )
      } catch (vacErr) {
        console.warn('[SQLite VACUUM]', vacErr?.message || vacErr)
      } finally {
        if (isDedicated) {
          await maintDb.$disconnect().catch(() => {})
        }
      }
    }

    await db.$queryRawUnsafe('PRAGMA optimize').catch(() => {})
    await db.$queryRawUnsafe('PRAGMA incremental_vacuum(4000)').catch(() => {})
    const mode = aggressive || statsBefore.walSizeMb >= 32 ? 'TRUNCATE' : 'PASSIVE'
    await db.$queryRawUnsafe(`PRAGMA wal_checkpoint(${mode})`).catch(() => {})
  } catch {}
  return {
    before: statsBefore,
    after: getDatabaseStorageStats(),
  }
}

async function closeDb() {
  try {
    await prisma.$queryRawUnsafe('PRAGMA optimize').catch(() => {})
    await prisma.$queryRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => {})
  } catch {}
  await prisma.$disconnect();
}

export { prisma, initDb, closeDb, getDatabaseStorageStats, optimizeAndCheckpointDb }
