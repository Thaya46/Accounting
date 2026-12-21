-- CreateTable
CREATE TABLE "support_visits" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "note" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "support_visits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "support_visits_sessionId_workspaceId_idx" ON "support_visits"("sessionId", "workspaceId");

-- CreateIndex
CREATE INDEX "support_visits_workspaceId_startedAt_idx" ON "support_visits"("workspaceId", "startedAt");

-- AddForeignKey
ALTER TABLE "support_visits" ADD CONSTRAINT "support_visits_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_visits" ADD CONSTRAINT "support_visits_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_visits" ADD CONSTRAINT "support_visits_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

