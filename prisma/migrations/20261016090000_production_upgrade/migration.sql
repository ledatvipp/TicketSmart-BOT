-- Option: SLA mục tiêu giải quyết ticket (phút) - override tùy chọn theo option
ALTER TABLE "Option" ADD COLUMN "slaResolutionMinutes" INTEGER;

-- GuildConfig: SLA mục tiêu giải quyết ticket toàn cục (phút) - mặc định 1440 phút (24 giờ)
ALTER TABLE "GuildConfig" ADD COLUMN "slaResolutionMinutes" INTEGER NOT NULL DEFAULT 1440;
