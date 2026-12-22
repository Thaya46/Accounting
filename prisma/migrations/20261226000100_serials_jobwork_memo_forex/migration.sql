-- Milestone 16: serial numbers, job work, memo vouchers, foreign-currency banks and forex revaluation.

-- Serial numbers
ALTER TABLE "stock_items" ADD COLUMN "serialNumbers" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "invoice_lines" ADD COLUMN "serials" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "trade_document_lines" ADD COLUMN "serials" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "stock_journal_lines" ADD COLUMN "serials" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "stock_openings" ADD COLUMN "serials" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Job work
ALTER TABLE "godowns" ADD COLUMN "jobWorkerId" TEXT;
ALTER TABLE "stock_journals" ADD COLUMN "goodsType" VARCHAR(8),
ADD COLUMN "natureOfJob" VARCHAR(120),
ADD COLUMN "partyId" TEXT,
ADD COLUMN "sourceId" TEXT,
ADD COLUMN "workerChallan" VARCHAR(30),
ADD COLUMN "workerChallanDate" DATE,
ADD COLUMN "gstRegistrationId" TEXT;
ALTER TABLE "stock_journal_lines" ADD COLUMN "waste" DECIMAL(18,3);
CREATE UNIQUE INDEX "godowns_jobWorkerId_key" ON "godowns"("jobWorkerId");
CREATE INDEX "stock_journals_workspaceId_partyId_idx" ON "stock_journals"("workspaceId", "partyId");
ALTER TABLE "godowns" ADD CONSTRAINT "godowns_jobWorkerId_fkey" FOREIGN KEY ("jobWorkerId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_journals" ADD CONSTRAINT "stock_journals_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_journals" ADD CONSTRAINT "stock_journals_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "stock_journals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Memo vouchers
ALTER TABLE "transactions" ADD COLUMN "memo" BOOLEAN NOT NULL DEFAULT false;

-- Foreign-currency bank and cash accounts
ALTER TABLE "accounts" ADD COLUMN "currency" VARCHAR(3);
ALTER TABLE "journal_lines" ADD COLUMN "foreignAmount" DECIMAL(18,2);

-- Forex revaluation
CREATE TABLE "forex_revaluations" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "rates" JSONB NOT NULL,
    "transactionId" TEXT,
    "reversalId" TEXT,
    "status" VARCHAR(10) NOT NULL DEFAULT 'POSTED',
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "forex_revaluations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "forex_revaluations_transactionId_key" ON "forex_revaluations"("transactionId");
CREATE UNIQUE INDEX "forex_revaluations_reversalId_key" ON "forex_revaluations"("reversalId");
CREATE INDEX "forex_revaluations_workspaceId_date_idx" ON "forex_revaluations"("workspaceId", "date");
ALTER TABLE "forex_revaluations" ADD CONSTRAINT "forex_revaluations_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
