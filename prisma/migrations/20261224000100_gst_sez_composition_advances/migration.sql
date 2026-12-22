-- Milestone 14: SEZ supplies and deemed exports, composition dealers, advances received with GST.

ALTER TABLE "gst_registrations" ADD COLUMN "scheme" VARCHAR(12) NOT NULL DEFAULT 'REGULAR',
ADD COLUMN "compositionRate" DECIMAL(5,2);

ALTER TABLE "transactions" ADD COLUMN "supplyType" VARCHAR(8),
ADD COLUMN "gstAdvance" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "advance_adjustments" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "advanceId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "taxable" DECIMAL(18,2) NOT NULL,
    "cgst" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "sgst" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "igst" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "rate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "place" VARCHAR(2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "advance_adjustments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "advance_adjustments_workspaceId_advanceId_idx" ON "advance_adjustments"("workspaceId", "advanceId");
CREATE INDEX "advance_adjustments_invoiceId_idx" ON "advance_adjustments"("invoiceId");

ALTER TABLE "advance_adjustments" ADD CONSTRAINT "advance_adjustments_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "advance_adjustments" ADD CONSTRAINT "advance_adjustments_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "advance_adjustments" ADD CONSTRAINT "advance_adjustments_advanceId_fkey" FOREIGN KEY ("advanceId") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
