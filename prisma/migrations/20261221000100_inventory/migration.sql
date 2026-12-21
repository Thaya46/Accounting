-- AlterTable
ALTER TABLE "workspace_settings" ADD COLUMN     "stockOpeningDate" DATE;

-- AlterTable
ALTER TABLE "invoice_lines" ADD COLUMN     "godownId" TEXT,
ADD COLUMN     "stockItemId" TEXT;

-- CreateTable
CREATE TABLE "godowns" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "address" VARCHAR(200),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "godowns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_groups" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_items" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "sku" VARCHAR(40),
    "groupId" TEXT,
    "unit" VARCHAR(3) NOT NULL DEFAULT 'NOS',
    "hsnCode" VARCHAR(8),
    "gstRate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "salesRate" DECIMAL(18,2),
    "purchaseRate" DECIMAL(18,2),
    "reorderLevel" DECIMAL(18,3),
    "valuation" VARCHAR(8) NOT NULL DEFAULT 'AVERAGE',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_openings" (
    "itemId" TEXT NOT NULL,
    "godownId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "value" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "stock_openings_pkey" PRIMARY KEY ("itemId","godownId")
);

-- CreateTable
CREATE TABLE "stock_journals" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "date" DATE NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "narration" VARCHAR(400),
    "status" VARCHAR(10) NOT NULL DEFAULT 'POSTED',
    "requestId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" TEXT,
    "cancelReason" VARCHAR(400),

    CONSTRAINT "stock_journals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_journal_lines" (
    "id" TEXT NOT NULL,
    "journalId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "itemId" TEXT NOT NULL,
    "godownId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "value" DECIMAL(18,2),

    CONSTRAINT "stock_journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "godowns_workspaceId_name_key" ON "godowns"("workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "stock_groups_workspaceId_name_key" ON "stock_groups"("workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "stock_items_workspaceId_name_key" ON "stock_items"("workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "stock_items_workspaceId_sku_key" ON "stock_items"("workspaceId", "sku");

-- CreateIndex
CREATE INDEX "stock_openings_workspaceId_idx" ON "stock_openings"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_journals_requestId_key" ON "stock_journals"("requestId");

-- CreateIndex
CREATE INDEX "stock_journals_workspaceId_date_idx" ON "stock_journals"("workspaceId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "stock_journals_workspaceId_number_key" ON "stock_journals"("workspaceId", "number");

-- CreateIndex
CREATE INDEX "stock_journal_lines_workspaceId_itemId_idx" ON "stock_journal_lines"("workspaceId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_journal_lines_journalId_lineNo_key" ON "stock_journal_lines"("journalId", "lineNo");

-- CreateIndex
CREATE INDEX "invoice_lines_workspaceId_stockItemId_idx" ON "invoice_lines"("workspaceId", "stockItemId");

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "stock_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_godownId_fkey" FOREIGN KEY ("godownId") REFERENCES "godowns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "godowns" ADD CONSTRAINT "godowns_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_groups" ADD CONSTRAINT "stock_groups_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "stock_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_openings" ADD CONSTRAINT "stock_openings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_openings" ADD CONSTRAINT "stock_openings_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "stock_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_openings" ADD CONSTRAINT "stock_openings_godownId_fkey" FOREIGN KEY ("godownId") REFERENCES "godowns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_journals" ADD CONSTRAINT "stock_journals_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_journal_lines" ADD CONSTRAINT "stock_journal_lines_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_journal_lines" ADD CONSTRAINT "stock_journal_lines_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "stock_journals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_journal_lines" ADD CONSTRAINT "stock_journal_lines_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "stock_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_journal_lines" ADD CONSTRAINT "stock_journal_lines_godownId_fkey" FOREIGN KEY ("godownId") REFERENCES "godowns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

