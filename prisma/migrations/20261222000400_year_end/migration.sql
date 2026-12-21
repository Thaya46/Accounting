-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "depreciationRate" DECIMAL(5,2);

-- CreateTable
CREATE TABLE "year_ends" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "fyStart" DATE NOT NULL,
    "fyEnd" DATE NOT NULL,
    "status" VARCHAR(8) NOT NULL DEFAULT 'OPEN',
    "depreciationTxnId" TEXT,
    "transferTxnId" TEXT,
    "transferAmount" DECIMAL(18,2),
    "profit" DECIMAL(18,2),
    "closingStock" DECIMAL(18,2),
    "lockBefore" DATE,
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "closedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "year_ends_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "year_ends_depreciationTxnId_key" ON "year_ends"("depreciationTxnId");

-- CreateIndex
CREATE UNIQUE INDEX "year_ends_transferTxnId_key" ON "year_ends"("transferTxnId");

-- CreateIndex
CREATE UNIQUE INDEX "year_ends_workspaceId_fyStart_key" ON "year_ends"("workspaceId", "fyStart");

-- AddForeignKey
ALTER TABLE "year_ends" ADD CONSTRAINT "year_ends_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "year_ends" ADD CONSTRAINT "year_ends_depreciationTxnId_fkey" FOREIGN KEY ("depreciationTxnId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "year_ends" ADD CONSTRAINT "year_ends_transferTxnId_fkey" FOREIGN KEY ("transferTxnId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

