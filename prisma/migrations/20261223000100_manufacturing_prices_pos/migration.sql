-- Milestone 11: bills of materials and manufacturing journals, price levels and price lists, barcodes, point of sale.

-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "priceLevelId" TEXT;

-- AlterTable
ALTER TABLE "stock_items" ADD COLUMN     "barcode" VARCHAR(40);

-- AlterTable
ALTER TABLE "stock_journal_lines" ADD COLUMN     "costShare" DECIMAL(5,2),
ADD COLUMN     "role" VARCHAR(10);

-- AlterTable
ALTER TABLE "stock_journals" ADD COLUMN     "additionalCost" DECIMAL(18,2),
ADD COLUMN     "bomId" TEXT,
ADD COLUMN     "costs" JSONB,
ALTER COLUMN "kind" SET DATA TYPE VARCHAR(12);

-- CreateTable
CREATE TABLE "bills_of_materials" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "notes" VARCHAR(400),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "bills_of_materials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bom_lines" (
    "id" TEXT NOT NULL,
    "bomId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "itemId" TEXT,
    "quantity" DECIMAL(18,3),
    "description" VARCHAR(120),
    "amount" DECIMAL(18,2),
    "costShare" DECIMAL(5,2),

CONSTRAINT "bom_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_levels" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "includesTax" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "price_levels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_list_entries" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "levelId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "fromDate" DATE NOT NULL,
    "minQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "rate" DECIMAL(18,2) NOT NULL,
    "discountPct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "price_list_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_settings" (
    "workspaceId" TEXT NOT NULL,
    "partyId" TEXT,
    "incomeAccountId" TEXT,
    "taxAccountId" TEXT,
    "registrationId" TEXT,
    "godownId" TEXT,
    "priceLevelId" TEXT,
    "cashAccountId" TEXT,
    "cardAccountId" TEXT,
    "upiAccountId" TEXT,
    "roundOffAccountId" TEXT,
    "roundOff" BOOLEAN NOT NULL DEFAULT true,
    "prefix" VARCHAR(5) NOT NULL DEFAULT 'POS',
    "receiptFooter" VARCHAR(200),
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "pos_settings_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "pos_bills" (
    "transactionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "date" DATE NOT NULL,
    "total" DECIMAL(18,2) NOT NULL,
    "roundOff" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "payments" JSONB NOT NULL,
    "tendered" DECIMAL(18,2),
    "change" DECIMAL(18,2),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "pos_bills_pkey" PRIMARY KEY ("transactionId")
);

-- CreateIndex
CREATE INDEX "bills_of_materials_workspaceId_idx" ON "bills_of_materials"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "bills_of_materials_itemId_name_key" ON "bills_of_materials"("itemId", "name");

-- CreateIndex
CREATE INDEX "bom_lines_workspaceId_itemId_idx" ON "bom_lines"("workspaceId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "bom_lines_bomId_lineNo_key" ON "bom_lines"("bomId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "price_levels_workspaceId_name_key" ON "price_levels"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "price_list_entries_workspaceId_itemId_idx" ON "price_list_entries"("workspaceId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "price_list_entries_levelId_itemId_fromDate_minQty_key" ON "price_list_entries"("levelId", "itemId", "fromDate", "minQty");

-- CreateIndex
CREATE INDEX "pos_bills_workspaceId_date_idx" ON "pos_bills"("workspaceId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "stock_items_workspaceId_barcode_key" ON "stock_items"("workspaceId", "barcode");

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_priceLevelId_fkey" FOREIGN KEY ("priceLevelId") REFERENCES "price_levels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_journals" ADD CONSTRAINT "stock_journals_bomId_fkey" FOREIGN KEY ("bomId") REFERENCES "bills_of_materials"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills_of_materials" ADD CONSTRAINT "bills_of_materials_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills_of_materials" ADD CONSTRAINT "bills_of_materials_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "stock_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bom_lines" ADD CONSTRAINT "bom_lines_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bom_lines" ADD CONSTRAINT "bom_lines_bomId_fkey" FOREIGN KEY ("bomId") REFERENCES "bills_of_materials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bom_lines" ADD CONSTRAINT "bom_lines_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "stock_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_levels" ADD CONSTRAINT "price_levels_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_list_entries" ADD CONSTRAINT "price_list_entries_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_list_entries" ADD CONSTRAINT "price_list_entries_levelId_fkey" FOREIGN KEY ("levelId") REFERENCES "price_levels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_list_entries" ADD CONSTRAINT "price_list_entries_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "stock_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_settings" ADD CONSTRAINT "pos_settings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_bills" ADD CONSTRAINT "pos_bills_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pos_bills" ADD CONSTRAINT "pos_bills_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
