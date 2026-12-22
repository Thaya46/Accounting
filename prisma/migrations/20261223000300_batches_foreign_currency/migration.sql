-- Milestone 13: batches with expiry dates, and invoices and bills in a foreign currency.

-- Foreign currency: totals on the document, prices on its lines, amounts on its bill references.
ALTER TABLE "transactions" ADD COLUMN "foreignAmount" DECIMAL(18,2),
ADD COLUMN "foreignCurrency" VARCHAR(3),
ADD COLUMN "foreignRate" DECIMAL(18,6),
ADD COLUMN "portCode" VARCHAR(6),
ADD COLUMN "shippingBillDate" DATE,
ADD COLUMN "shippingBillNumber" VARCHAR(20);

ALTER TABLE "invoice_lines" ADD COLUMN "batchId" TEXT,
ADD COLUMN "foreignRate" DECIMAL(18,4),
ADD COLUMN "foreignValue" DECIMAL(18,2);

ALTER TABLE "bill_allocations" ADD COLUMN "currency" VARCHAR(3),
ADD COLUMN "foreignAmount" DECIMAL(18,2);

-- Batches
ALTER TABLE "stock_items" ADD COLUMN "batchWise" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "expiryDates" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "stock_journal_lines" ADD COLUMN "batchId" TEXT;

ALTER TABLE "trade_document_lines" ADD COLUMN "batchId" TEXT;

CREATE TABLE "stock_batches" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "mfgDate" DATE,
    "expiryDate" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_batches_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "stock_opening_batches" (
    "itemId" TEXT NOT NULL,
    "godownId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,

    CONSTRAINT "stock_opening_batches_pkey" PRIMARY KEY ("itemId","godownId","batchId")
);

CREATE INDEX "stock_batches_workspaceId_expiryDate_idx" ON "stock_batches"("workspaceId", "expiryDate");
CREATE UNIQUE INDEX "stock_batches_itemId_number_key" ON "stock_batches"("itemId", "number");
CREATE INDEX "stock_opening_batches_workspaceId_idx" ON "stock_opening_batches"("workspaceId");

ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "stock_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "stock_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "stock_opening_batches" ADD CONSTRAINT "stock_opening_batches_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "stock_opening_batches" ADD CONSTRAINT "stock_opening_batches_godownId_fkey" FOREIGN KEY ("godownId") REFERENCES "godowns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_opening_batches" ADD CONSTRAINT "stock_opening_batches_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "stock_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "stock_journal_lines" ADD CONSTRAINT "stock_journal_lines_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "stock_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "trade_document_lines" ADD CONSTRAINT "trade_document_lines_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "stock_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
