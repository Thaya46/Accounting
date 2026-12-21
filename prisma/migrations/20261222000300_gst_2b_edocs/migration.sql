-- CreateTable
CREATE TABLE "gstr2b_imports" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "generatedOn" VARCHAR(10),
    "fileName" VARCHAR(200) NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "importedById" TEXT NOT NULL,
    "importedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gstr2b_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gstr2b_rows" (
    "id" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "section" VARCHAR(6) NOT NULL,
    "supplierGstin" VARCHAR(15) NOT NULL,
    "supplierName" VARCHAR(160) NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "date" DATE NOT NULL,
    "noteType" VARCHAR(1),
    "value" DECIMAL(18,2) NOT NULL,
    "taxable" DECIMAL(18,2) NOT NULL,
    "igst" DECIMAL(18,2) NOT NULL,
    "cgst" DECIMAL(18,2) NOT NULL,
    "sgst" DECIMAL(18,2) NOT NULL,
    "cess" DECIMAL(18,2) NOT NULL,
    "placeOfSupply" VARCHAR(2),
    "reverseCharge" BOOLEAN NOT NULL DEFAULT false,
    "itcAvailable" BOOLEAN NOT NULL DEFAULT true,
    "reason" VARCHAR(40),
    "supplierPeriod" VARCHAR(6),
    "linkedTransactionId" TEXT,

    CONSTRAINT "gstr2b_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gst_e_documents" (
    "transactionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "irn" VARCHAR(64),
    "ackNo" VARCHAR(20),
    "ackDate" TIMESTAMP(3),
    "signedQr" TEXT,
    "irnCancelled" BOOLEAN NOT NULL DEFAULT false,
    "transMode" VARCHAR(1),
    "distance" INTEGER,
    "vehicleNo" VARCHAR(15),
    "vehicleType" VARCHAR(1),
    "transporterId" VARCHAR(15),
    "transporterName" VARCHAR(100),
    "transDocNo" VARCHAR(15),
    "transDocDate" DATE,
    "ewbNo" VARCHAR(12),
    "ewbDate" TIMESTAMP(3),
    "ewbValidUntil" TIMESTAMP(3),
    "updatedById" TEXT NOT NULL,
    "updatedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gst_e_documents_pkey" PRIMARY KEY ("transactionId")
);

-- CreateIndex
CREATE UNIQUE INDEX "gstr2b_imports_workspaceId_registrationId_period_key" ON "gstr2b_imports"("workspaceId", "registrationId", "period");

-- CreateIndex
CREATE INDEX "gstr2b_rows_importId_idx" ON "gstr2b_rows"("importId");

-- CreateIndex
CREATE INDEX "gstr2b_rows_workspaceId_supplierGstin_idx" ON "gstr2b_rows"("workspaceId", "supplierGstin");

-- CreateIndex
CREATE INDEX "gstr2b_rows_linkedTransactionId_idx" ON "gstr2b_rows"("linkedTransactionId");

-- CreateIndex
CREATE INDEX "gst_e_documents_workspaceId_idx" ON "gst_e_documents"("workspaceId");

-- AddForeignKey
ALTER TABLE "gstr2b_imports" ADD CONSTRAINT "gstr2b_imports_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gstr2b_imports" ADD CONSTRAINT "gstr2b_imports_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "gst_registrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gstr2b_rows" ADD CONSTRAINT "gstr2b_rows_importId_fkey" FOREIGN KEY ("importId") REFERENCES "gstr2b_imports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gstr2b_rows" ADD CONSTRAINT "gstr2b_rows_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gstr2b_rows" ADD CONSTRAINT "gstr2b_rows_linkedTransactionId_fkey" FOREIGN KEY ("linkedTransactionId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gst_e_documents" ADD CONSTRAINT "gst_e_documents_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gst_e_documents" ADD CONSTRAINT "gst_e_documents_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

