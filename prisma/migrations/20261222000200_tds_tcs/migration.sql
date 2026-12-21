-- CreateTable
CREATE TABLE "tds_sections" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" VARCHAR(3) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "section" VARCHAR(40) NOT NULL,
    "oldSection" VARCHAR(12),
    "paymentCode" VARCHAR(8),
    "rateIndividual" DECIMAL(6,3) NOT NULL,
    "rateOther" DECIMAL(6,3) NOT NULL,
    "rateNoPan" DECIMAL(6,3) NOT NULL,
    "thresholdSingle" DECIMAL(18,2),
    "thresholdYear" DECIMAL(18,2),
    "onExcess" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tds_sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tds_entries" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "transactionId" TEXT NOT NULL,
    "sectionId" TEXT,
    "partyId" TEXT NOT NULL,
    "partyName" VARCHAR(160) NOT NULL,
    "pan" VARCHAR(10),
    "date" DATE NOT NULL,
    "base" DECIMAL(18,2) NOT NULL,
    "taxable" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "rate" DECIMAL(6,3) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "note" VARCHAR(20),
    "challanId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tds_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tds_challans" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" VARCHAR(3) NOT NULL,
    "transactionId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "bsrCode" VARCHAR(7) NOT NULL,
    "serialNo" VARCHAR(5) NOT NULL,
    "tax" DECIMAL(18,2) NOT NULL,
    "interest" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "fee" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "requestId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tds_challans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tds_sections_workspaceId_kind_name_key" ON "tds_sections"("workspaceId", "kind", "name");

-- CreateIndex
CREATE INDEX "tds_entries_workspaceId_kind_date_idx" ON "tds_entries"("workspaceId", "kind", "date");

-- CreateIndex
CREATE INDEX "tds_entries_workspaceId_partyId_sectionId_idx" ON "tds_entries"("workspaceId", "partyId", "sectionId");

-- CreateIndex
CREATE INDEX "tds_entries_transactionId_idx" ON "tds_entries"("transactionId");

-- CreateIndex
CREATE INDEX "tds_entries_challanId_idx" ON "tds_entries"("challanId");

-- CreateIndex
CREATE UNIQUE INDEX "tds_challans_transactionId_key" ON "tds_challans"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "tds_challans_requestId_key" ON "tds_challans"("requestId");

-- CreateIndex
CREATE INDEX "tds_challans_workspaceId_kind_date_idx" ON "tds_challans"("workspaceId", "kind", "date");

-- AddForeignKey
ALTER TABLE "tds_sections" ADD CONSTRAINT "tds_sections_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tds_entries" ADD CONSTRAINT "tds_entries_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tds_entries" ADD CONSTRAINT "tds_entries_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tds_entries" ADD CONSTRAINT "tds_entries_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "tds_sections"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tds_entries" ADD CONSTRAINT "tds_entries_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tds_entries" ADD CONSTRAINT "tds_entries_challanId_fkey" FOREIGN KEY ("challanId") REFERENCES "tds_challans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tds_challans" ADD CONSTRAINT "tds_challans_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tds_challans" ADD CONSTRAINT "tds_challans_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

