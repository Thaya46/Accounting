-- Bot and automation protection, set by the Super Admin.
ALTER TABLE "platform_settings" ADD COLUMN     "bannedMessage" VARCHAR(200) NOT NULL DEFAULT 'This is not an authorised browser.',
ADD COLUMN     "bannedTitle" VARCHAR(60) NOT NULL DEFAULT 'Banned',
ADD COLUMN     "botAiMode" VARCHAR(5) NOT NULL DEFAULT 'BLOCK',
ADD COLUMN     "botAllowedIps" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "botBrowserMode" VARCHAR(5) NOT NULL DEFAULT 'BLOCK',
ADD COLUMN     "botIdMode" VARCHAR(5) NOT NULL DEFAULT 'BLOCK',
ADD COLUMN     "botPageMode" VARCHAR(5) NOT NULL DEFAULT 'BLOCK',
ADD COLUMN     "botProtection" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "botStrongMode" VARCHAR(5) NOT NULL DEFAULT 'OFF';

-- CreateTable
CREATE TABLE "automation_blocks" (
    "id" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "ip" VARCHAR(45) NOT NULL,
    "check" VARCHAR(7) NOT NULL,
    "logOnly" BOOLEAN NOT NULL DEFAULT false,
    "reason" VARCHAR(300) NOT NULL,
    "path" VARCHAR(200) NOT NULL,
    "userAgent" VARCHAR(300) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "firstAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "automation_blocks_lastAt_idx" ON "automation_blocks"("lastAt");

-- CreateIndex
CREATE UNIQUE INDEX "automation_blocks_hour_ip_check_logOnly_key" ON "automation_blocks"("hour", "ip", "check", "logOnly");
