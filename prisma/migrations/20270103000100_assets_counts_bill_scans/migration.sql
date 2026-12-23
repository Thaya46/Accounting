-- AlterTable
ALTER TABLE "workspace_settings" ADD COLUMN     "depreciationBasis" VARCHAR(6) NOT NULL DEFAULT 'LEDGER';

-- CreateTable
CREATE TABLE "fixed_assets" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "classKey" VARCHAR(24) NOT NULL,
    "accountId" TEXT NOT NULL,
    "cost" DECIMAL(18,2) NOT NULL,
    "purchaseDate" DATE NOT NULL,
    "putToUse" DATE NOT NULL,
    "method" VARCHAR(4) NOT NULL DEFAULT 'SLM',
    "lifeYears" DECIMAL(5,2),
    "residual" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "slmYearly" DECIMAL(18,2),
    "wdvRate" DECIMAL(6,2),
    "shifts" INTEGER NOT NULL DEFAULT 1,
    "openingDate" DATE,
    "openingDepreciation" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "taxRate" DECIMAL(5,2),
    "taxOpening" DECIMAL(18,2),
    "location" VARCHAR(120),
    "serialNumber" VARCHAR(80),
    "supplier" VARCHAR(160),
    "billNumber" VARCHAR(100),
    "note" VARCHAR(400),
    "purchaseTxnId" TEXT,
    "disposalKind" VARCHAR(8),
    "disposedOn" DATE,
    "proceeds" DECIMAL(18,2),
    "disposalTxnId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fixed_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fixed_asset_charges" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "fyStart" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "transactionId" TEXT NOT NULL,

    CONSTRAINT "fixed_asset_charges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_counts" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "date" DATE NOT NULL,
    "godownId" TEXT NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'OPEN',
    "note" VARCHAR(400),
    "journalId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "bookedAt" TIMESTAMP(3),
    "bookedByName" TEXT,

    CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_count_lines" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "countId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "itemId" TEXT NOT NULL,
    "batchId" TEXT,
    "counted" DECIMAL(18,3),
    "serials" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "bookQty" DECIMAL(18,3),
    "note" VARCHAR(120),

    CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bill_scans" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "contentType" VARCHAR(40) NOT NULL,
    "size" INTEGER NOT NULL,
    "digest" VARCHAR(64) NOT NULL,
    "data" BYTEA,
    "status" VARCHAR(8) NOT NULL DEFAULT 'NEW',
    "reading" JSONB,
    "problem" VARCHAR(300),
    "readAt" TIMESTAMP(3),
    "transactionId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bill_scans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "fixed_assets_disposalTxnId_key" ON "fixed_assets"("disposalTxnId");

-- CreateIndex
CREATE INDEX "fixed_assets_workspaceId_accountId_idx" ON "fixed_assets"("workspaceId", "accountId");

-- CreateIndex
CREATE INDEX "fixed_assets_purchaseTxnId_idx" ON "fixed_assets"("purchaseTxnId");

-- CreateIndex
CREATE UNIQUE INDEX "fixed_assets_workspaceId_code_key" ON "fixed_assets"("workspaceId", "code");

-- CreateIndex
CREATE INDEX "fixed_asset_charges_workspaceId_fyStart_idx" ON "fixed_asset_charges"("workspaceId", "fyStart");

-- CreateIndex
CREATE INDEX "fixed_asset_charges_transactionId_idx" ON "fixed_asset_charges"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "fixed_asset_charges_assetId_transactionId_key" ON "fixed_asset_charges"("assetId", "transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_journalId_key" ON "stock_counts"("journalId");

-- CreateIndex
CREATE INDEX "stock_counts_workspaceId_date_idx" ON "stock_counts"("workspaceId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_workspaceId_number_key" ON "stock_counts"("workspaceId", "number");

-- CreateIndex
CREATE INDEX "stock_count_lines_workspaceId_itemId_idx" ON "stock_count_lines"("workspaceId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_count_lines_countId_lineNo_key" ON "stock_count_lines"("countId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "bill_scans_transactionId_key" ON "bill_scans"("transactionId");

-- CreateIndex
CREATE INDEX "bill_scans_workspaceId_status_idx" ON "bill_scans"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "bill_scans_workspaceId_digest_key" ON "bill_scans"("workspaceId", "digest");

-- AddForeignKey
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_purchaseTxnId_fkey" FOREIGN KEY ("purchaseTxnId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_disposalTxnId_fkey" FOREIGN KEY ("disposalTxnId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fixed_asset_charges" ADD CONSTRAINT "fixed_asset_charges_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fixed_asset_charges" ADD CONSTRAINT "fixed_asset_charges_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "fixed_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fixed_asset_charges" ADD CONSTRAINT "fixed_asset_charges_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_godownId_fkey" FOREIGN KEY ("godownId") REFERENCES "godowns"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "stock_journals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_countId_fkey" FOREIGN KEY ("countId") REFERENCES "stock_counts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "stock_items"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "stock_batches"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_scans" ADD CONSTRAINT "bill_scans_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_scans" ADD CONSTRAINT "bill_scans_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

