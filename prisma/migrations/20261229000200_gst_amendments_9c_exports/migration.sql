-- GSTR-1 amendments, GSTR-9C, CMP-08 split and export e-invoices (milestone 18).

-- Exports: the destination country, for the e-invoice (ExpDtls.CntCode).
ALTER TABLE "transactions" ADD COLUMN "exportCountry" VARCHAR(2);

-- A GSTR-1 marked as filed, with what it reported.
CREATE TABLE "gstr1_filings" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "filedOn" DATE NOT NULL,
    "arn" VARCHAR(15),
    "snapshot" JSONB NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'FILED',
    "requestId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "gstr1_filings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "gstr1_filings_requestId_key" ON "gstr1_filings"("requestId");
CREATE INDEX "gstr1_filings_workspaceId_registrationId_period_idx" ON "gstr1_filings"("workspaceId", "registrationId", "period");
ALTER TABLE "gstr1_filings" ADD CONSTRAINT "gstr1_filings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Figures entered for GSTR-9C and CMP-08.
CREATE TABLE "gst_statement_inputs" (
    "workspaceId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "form" VARCHAR(8) NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "entries" JSONB NOT NULL,
    "updatedById" TEXT NOT NULL,
    "updatedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "gst_statement_inputs_pkey" PRIMARY KEY ("workspaceId","registrationId","form","period")
);
ALTER TABLE "gst_statement_inputs" ADD CONSTRAINT "gst_statement_inputs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
