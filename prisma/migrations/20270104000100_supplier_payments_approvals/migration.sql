-- Milestone 24: supplier payments through a bank file, emailed orders and payslips, approval by two people.

-- A second approval, by someone else, from this amount. Null: one approval is enough.
ALTER TABLE "workspace_settings" ADD COLUMN "secondApprovalThreshold" DECIMAL(18,2);

-- How many approvals a voucher needs, set when it is submitted, and the first of two.
ALTER TABLE "transactions" ADD COLUMN "approvalsNeeded" SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE "transactions" ADD COLUMN "firstApprovedById" TEXT;
ALTER TABLE "transactions" ADD COLUMN "firstApprovedByName" TEXT;
ALTER TABLE "transactions" ADD COLUMN "firstApprovedAt" TIMESTAMP(3);

-- Where payslips go, and when each payslip, quotation or order was last emailed.
ALTER TABLE "employees" ADD COLUMN "email" VARCHAR(160);
ALTER TABLE "pay_run_lines" ADD COLUMN "emailedAt" TIMESTAMP(3);
ALTER TABLE "pay_run_lines" ADD COLUMN "emailedTo" VARCHAR(160);
ALTER TABLE "trade_documents" ADD COLUMN "emailedAt" TIMESTAMP(3);
ALTER TABLE "trade_documents" ADD COLUMN "emailedTo" VARCHAR(160);

-- The bank account a supplier is paid into. The number is encrypted.
CREATE TABLE "supplier_banks" (
    "accountId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "holderName" VARCHAR(120) NOT NULL,
    "numberEnc" TEXT NOT NULL,
    "last4" VARCHAR(4) NOT NULL,
    "ifsc" VARCHAR(11) NOT NULL,
    "bankName" VARCHAR(80),
    "changedAt" TIMESTAMP(3) NOT NULL,
    "changedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_banks_pkey" PRIMARY KEY ("accountId")
);

-- Bills of several suppliers paid together: one payment voucher for each supplier.
CREATE TABLE "supplier_payments" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "accountId" TEXT NOT NULL,
    "payDate" DATE NOT NULL,
    "remarks" VARCHAR(60),
    "total" DECIMAL(18,2) NOT NULL,
    "requestId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id")
);

-- The bank files made for them.
CREATE TABLE "supplier_payment_files" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "payDate" DATE NOT NULL,
    "layoutName" VARCHAR(60) NOT NULL,
    "fileName" VARCHAR(120) NOT NULL,
    "content" TEXT NOT NULL,
    "payees" INTEGER NOT NULL,
    "total" DECIMAL(18,2) NOT NULL,
    "status" VARCHAR(9) NOT NULL DEFAULT 'CREATED',
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_payment_files_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "supplier_payment_lines" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "transactionId" TEXT NOT NULL,
    "fileId" TEXT,
    "bankChangedAt" TIMESTAMP(3) NOT NULL,
    "accountLast4" VARCHAR(4) NOT NULL,
    "emailedAt" TIMESTAMP(3),
    "emailedTo" VARCHAR(160),

    CONSTRAINT "supplier_payment_lines_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "supplier_banks_workspaceId_idx" ON "supplier_banks"("workspaceId");
CREATE UNIQUE INDEX "supplier_payments_requestId_key" ON "supplier_payments"("requestId");
CREATE UNIQUE INDEX "supplier_payments_workspaceId_number_key" ON "supplier_payments"("workspaceId", "number");
CREATE INDEX "supplier_payments_workspaceId_createdAt_idx" ON "supplier_payments"("workspaceId", "createdAt");
CREATE INDEX "supplier_payment_files_workspaceId_idx" ON "supplier_payment_files"("workspaceId");
CREATE INDEX "supplier_payment_files_paymentId_idx" ON "supplier_payment_files"("paymentId");
CREATE UNIQUE INDEX "supplier_payment_lines_transactionId_key" ON "supplier_payment_lines"("transactionId");
CREATE UNIQUE INDEX "supplier_payment_lines_paymentId_partyId_key" ON "supplier_payment_lines"("paymentId", "partyId");
CREATE INDEX "supplier_payment_lines_partyId_idx" ON "supplier_payment_lines"("partyId");
CREATE INDEX "supplier_payment_lines_fileId_idx" ON "supplier_payment_lines"("fileId");

ALTER TABLE "supplier_banks" ADD CONSTRAINT "supplier_banks_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supplier_banks" ADD CONSTRAINT "supplier_banks_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "supplier_payment_files" ADD CONSTRAINT "supplier_payment_files_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supplier_payment_files" ADD CONSTRAINT "supplier_payment_files_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "supplier_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supplier_payment_lines" ADD CONSTRAINT "supplier_payment_lines_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "supplier_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supplier_payment_lines" ADD CONSTRAINT "supplier_payment_lines_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "accounts"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "supplier_payment_lines" ADD CONSTRAINT "supplier_payment_lines_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supplier_payment_lines" ADD CONSTRAINT "supplier_payment_lines_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "supplier_payment_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;
