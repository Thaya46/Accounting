-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "itcUse" VARCHAR(8),
ADD COLUMN     "msmeActivity" VARCHAR(13),
ADD COLUMN     "msmeAgreedDays" SMALLINT,
ADD COLUMN     "msmeType" VARCHAR(6),
ADD COLUMN     "udyamNumber" VARCHAR(19);

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "itcUse" VARCHAR(8) NOT NULL DEFAULT 'ELIGIBLE';

-- AlterTable
ALTER TABLE "gst_registrations" ADD COLUMN     "returnFrequency" VARCHAR(9) NOT NULL DEFAULT 'MONTHLY';

-- CreateTable
CREATE TABLE "bills_of_entry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "purchaseId" TEXT,
    "number" VARCHAR(7) NOT NULL,
    "date" DATE NOT NULL,
    "portCode" VARCHAR(6) NOT NULL,
    "fromSez" BOOLEAN NOT NULL DEFAULT false,
    "supplierGstin" VARCHAR(15),
    "assessableValue" DECIMAL(18,2) NOT NULL,
    "basicDuty" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "welfareSurcharge" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "otherDuty" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "igstRate" DECIMAL(5,2) NOT NULL,
    "igst" DECIMAL(18,2) NOT NULL,
    "cess" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "requestId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bills_of_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gst_challans" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "cpin" VARCHAR(14) NOT NULL,
    "cin" VARCHAR(18),
    "date" DATE NOT NULL,
    "amounts" JSONB NOT NULL,
    "total" DECIMAL(18,2) NOT NULL,
    "requestId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gst_challans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gst_returns" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "filedOn" DATE NOT NULL,
    "arn" VARCHAR(15),
    "figures" JSONB NOT NULL,
    "reversalId" TEXT,
    "transactionId" TEXT,
    "status" VARCHAR(10) NOT NULL DEFAULT 'FILED',
    "requestId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gst_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gst_itc_reversals" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "transactionId" TEXT,
    "rule" VARCHAR(8) NOT NULL,
    "igst" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "cgst" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "sgst" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "cess" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "unpaid" DECIMAL(18,2),

    CONSTRAINT "gst_itc_reversals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bills_of_entry_transactionId_key" ON "bills_of_entry"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "bills_of_entry_requestId_key" ON "bills_of_entry"("requestId");

-- CreateIndex
CREATE INDEX "bills_of_entry_workspaceId_registrationId_date_idx" ON "bills_of_entry"("workspaceId", "registrationId", "date");

-- CreateIndex
CREATE INDEX "bills_of_entry_purchaseId_idx" ON "bills_of_entry"("purchaseId");

-- CreateIndex
CREATE UNIQUE INDEX "gst_challans_transactionId_key" ON "gst_challans"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "gst_challans_requestId_key" ON "gst_challans"("requestId");

-- CreateIndex
CREATE INDEX "gst_challans_workspaceId_registrationId_date_idx" ON "gst_challans"("workspaceId", "registrationId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "gst_returns_reversalId_key" ON "gst_returns"("reversalId");

-- CreateIndex
CREATE UNIQUE INDEX "gst_returns_transactionId_key" ON "gst_returns"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "gst_returns_requestId_key" ON "gst_returns"("requestId");

-- CreateIndex
CREATE INDEX "gst_returns_workspaceId_registrationId_period_idx" ON "gst_returns"("workspaceId", "registrationId", "period");

-- CreateIndex
CREATE INDEX "gst_itc_reversals_workspaceId_transactionId_idx" ON "gst_itc_reversals"("workspaceId", "transactionId");

-- CreateIndex
CREATE INDEX "gst_itc_reversals_returnId_idx" ON "gst_itc_reversals"("returnId");

-- AddForeignKey
ALTER TABLE "bills_of_entry" ADD CONSTRAINT "bills_of_entry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gst_challans" ADD CONSTRAINT "gst_challans_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gst_returns" ADD CONSTRAINT "gst_returns_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gst_itc_reversals" ADD CONSTRAINT "gst_itc_reversals_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "gst_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

