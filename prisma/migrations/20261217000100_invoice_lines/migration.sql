-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "gstRegistrationId" TEXT,
ADD COLUMN     "partyAddress" TEXT,
ADD COLUMN     "partyGstin" VARCHAR(15),
ADD COLUMN     "partyName" TEXT,
ADD COLUMN     "partyState" VARCHAR(2),
ADD COLUMN     "placeOfSupply" VARCHAR(2);

-- CreateTable
CREATE TABLE "invoice_lines" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "hsnCode" VARCHAR(8),
    "quantity" DECIMAL(18,3) NOT NULL,
    "unit" VARCHAR(3) NOT NULL DEFAULT 'NOS',
    "rate" DECIMAL(18,2) NOT NULL,
    "discountPct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "taxableValue" DECIMAL(18,2) NOT NULL,
    "gstRate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "cgstAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "sgstAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "igstAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "accountId" TEXT NOT NULL,

    CONSTRAINT "invoice_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_profiles" (
    "workspaceId" TEXT NOT NULL,
    "address" TEXT,
    "stateCode" VARCHAR(2),
    "phone" TEXT,
    "email" TEXT,
    "pan" VARCHAR(10),
    "bankName" TEXT,
    "bankAccount" TEXT,
    "bankIfsc" VARCHAR(11),
    "bankBranch" TEXT,
    "upiId" TEXT,
    "terms" TEXT,
    "signatory" TEXT,
    "logo" TEXT,
    "salesPrefix" VARCHAR(5) NOT NULL DEFAULT 'INV',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "invoice_profiles_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "document_series" (
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "financialYear" INTEGER NOT NULL,
    "nextNumber" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "document_series_pkey" PRIMARY KEY ("workspaceId","kind","financialYear")
);

-- CreateIndex
CREATE INDEX "invoice_lines_workspaceId_hsnCode_idx" ON "invoice_lines"("workspaceId", "hsnCode");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_lines_transactionId_lineNo_key" ON "invoice_lines"("transactionId", "lineNo");

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_gstRegistrationId_fkey" FOREIGN KEY ("gstRegistrationId") REFERENCES "gst_registrations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_profiles" ADD CONSTRAINT "invoice_profiles_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_series" ADD CONSTRAINT "document_series_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

