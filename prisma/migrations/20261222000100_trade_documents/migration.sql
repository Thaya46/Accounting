-- AlterTable
ALTER TABLE "invoice_lines" ADD COLUMN     "sourceLineId" TEXT;

-- CreateTable
CREATE TABLE "trade_documents" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "date" DATE NOT NULL,
    "dueDate" DATE,
    "partyId" TEXT NOT NULL,
    "partyName" VARCHAR(160) NOT NULL,
    "partyGstin" VARCHAR(15),
    "partyAddress" VARCHAR(400),
    "placeOfSupply" VARCHAR(2),
    "gstRegistrationId" TEXT,
    "gstMode" VARCHAR(10) NOT NULL DEFAULT 'none',
    "reference" VARCHAR(100),
    "notes" VARCHAR(1000),
    "taxableAmount" DECIMAL(18,2) NOT NULL,
    "taxAmount" DECIMAL(18,2) NOT NULL,
    "totalAmount" DECIMAL(18,2) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'OPEN',
    "sourceId" TEXT,
    "requestId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,
    "closeReason" VARCHAR(400),

    CONSTRAINT "trade_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade_document_lines" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "description" VARCHAR(120) NOT NULL,
    "hsnCode" VARCHAR(8),
    "quantity" DECIMAL(18,3) NOT NULL,
    "unit" VARCHAR(3) NOT NULL DEFAULT 'NOS',
    "rate" DECIMAL(18,2) NOT NULL,
    "discountPct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "gstRate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "taxableValue" DECIMAL(18,2) NOT NULL,
    "taxAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "stockItemId" TEXT,
    "godownId" TEXT,
    "sourceLineId" TEXT,

    CONSTRAINT "trade_document_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "trade_documents_requestId_key" ON "trade_documents"("requestId");

-- CreateIndex
CREATE INDEX "trade_documents_workspaceId_kind_date_idx" ON "trade_documents"("workspaceId", "kind", "date");

-- CreateIndex
CREATE INDEX "trade_documents_workspaceId_partyId_idx" ON "trade_documents"("workspaceId", "partyId");

-- CreateIndex
CREATE UNIQUE INDEX "trade_documents_workspaceId_kind_number_key" ON "trade_documents"("workspaceId", "kind", "number");

-- CreateIndex
CREATE INDEX "trade_document_lines_workspaceId_stockItemId_idx" ON "trade_document_lines"("workspaceId", "stockItemId");

-- CreateIndex
CREATE INDEX "trade_document_lines_sourceLineId_idx" ON "trade_document_lines"("sourceLineId");

-- CreateIndex
CREATE UNIQUE INDEX "trade_document_lines_documentId_lineNo_key" ON "trade_document_lines"("documentId", "lineNo");

-- CreateIndex
CREATE INDEX "invoice_lines_sourceLineId_idx" ON "invoice_lines"("sourceLineId");

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_sourceLineId_fkey" FOREIGN KEY ("sourceLineId") REFERENCES "trade_document_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_documents" ADD CONSTRAINT "trade_documents_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_documents" ADD CONSTRAINT "trade_documents_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_documents" ADD CONSTRAINT "trade_documents_gstRegistrationId_fkey" FOREIGN KEY ("gstRegistrationId") REFERENCES "gst_registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_documents" ADD CONSTRAINT "trade_documents_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "trade_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_document_lines" ADD CONSTRAINT "trade_document_lines_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_document_lines" ADD CONSTRAINT "trade_document_lines_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "trade_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_document_lines" ADD CONSTRAINT "trade_document_lines_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "stock_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_document_lines" ADD CONSTRAINT "trade_document_lines_godownId_fkey" FOREIGN KEY ("godownId") REFERENCES "godowns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_document_lines" ADD CONSTRAINT "trade_document_lines_sourceLineId_fkey" FOREIGN KEY ("sourceLineId") REFERENCES "trade_document_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

