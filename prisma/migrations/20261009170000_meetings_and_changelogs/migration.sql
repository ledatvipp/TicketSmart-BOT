-- Milestone M1: Quản lý Cuộc họp, Điểm danh & Changelogs định kỳ 3 ngày

-- CreateTable: Meeting
CREATE TABLE "Meeting" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "scheduledAt" DATETIME NOT NULL,
    "attendanceDeadline" DATETIME,
    "voiceUrl" TEXT NOT NULL,
    "voiceChannelId" TEXT,
    "announcementChannelId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "defaultPenalty" INTEGER NOT NULL DEFAULT 100000,
    "thirdPenalty" INTEGER NOT NULL DEFAULT 500000,
    "requiredUserIds" TEXT NOT NULL DEFAULT '[]',
    "remindMessageId" TEXT,
    "remindDmSent" BOOLEAN NOT NULL DEFAULT false,
    "checkinMessageId" TEXT,
    "aiSummary" TEXT,
    "notes" TEXT,
    "creatorId" TEXT NOT NULL,
    "creatorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable: MeetingAttendee
CREATE TABLE "MeetingAttendee" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "meetingId" TEXT NOT NULL,
    "discordId" TEXT NOT NULL,
    "discordName" TEXT,
    "discordAvatar" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "excuseReason" TEXT,
    "excusedAt" DATETIME,
    "checkedInAt" DATETIME,
    "penaltyAmount" INTEGER NOT NULL DEFAULT 0,
    "penaltyReason" TEXT,
    "violationCountInMonth" INTEGER NOT NULL DEFAULT 0,
    "adminNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MeetingAttendee_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable: Changelog
CREATE TABLE "Changelog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "version" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'GENERAL',
    "content" TEXT NOT NULL,
    "rawNotes" TEXT,
    "tags" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "aiRefined" BOOLEAN NOT NULL DEFAULT false,
    "aiSummary" TEXT,
    "authorId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "authorAvatar" TEXT,
    "discordChannelId" TEXT,
    "discordMessageId" TEXT,
    "publishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable: ChangelogSchedule
CREATE TABLE "ChangelogSchedule" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'global',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "channelId" TEXT,
    "intervalDays" INTEGER NOT NULL DEFAULT 3,
    "lastRemindedAt" DATETIME,
    "nextReminderAt" DATETIME,
    "lastMessageId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "Meeting_status_scheduledAt_idx" ON "Meeting"("status", "scheduledAt");
CREATE INDEX "Meeting_scheduledAt_idx" ON "Meeting"("scheduledAt");

-- CreateIndex
CREATE UNIQUE INDEX "MeetingAttendee_meetingId_discordId_key" ON "MeetingAttendee"("meetingId", "discordId");
CREATE INDEX "MeetingAttendee_discordId_status_idx" ON "MeetingAttendee"("discordId", "status");
CREATE INDEX "MeetingAttendee_meetingId_status_idx" ON "MeetingAttendee"("meetingId", "status");
CREATE INDEX "MeetingAttendee_createdAt_idx" ON "MeetingAttendee"("createdAt");

-- CreateIndex
CREATE INDEX "Changelog_status_publishedAt_idx" ON "Changelog"("status", "publishedAt");
CREATE INDEX "Changelog_version_idx" ON "Changelog"("version");
CREATE INDEX "Changelog_category_idx" ON "Changelog"("category");
CREATE INDEX "Changelog_createdAt_idx" ON "Changelog"("createdAt");
