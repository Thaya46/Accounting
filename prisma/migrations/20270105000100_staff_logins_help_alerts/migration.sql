-- Milestone 25: staff logins with leave requests and expense claims, the setup checklist, and alerts when something fails.

-- The person who signs in as an employee.
ALTER TABLE "employees" ADD COLUMN     "userId" TEXT;
CREATE UNIQUE INDEX "employees_workspaceId_userId_key" ON "employees"("workspaceId", "userId");
ALTER TABLE "employees" ADD CONSTRAINT "employees_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Setup checklist: steps marked as not needed, and whether the dashboard still shows it.
ALTER TABLE "workspace_settings" ADD COLUMN     "setupHidden" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "setupSkipped" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Alerts to the Super Admin, and the last run of the daily job.
ALTER TABLE "platform_settings" ADD COLUMN     "alertEmail" VARCHAR(254),
ADD COLUMN     "alertsEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "dailyJob" JSONB,
ADD COLUMN     "dailyJobAt" TIMESTAMP(3);

-- Leave asked for by employees.
CREATE TABLE "leave_requests" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "leaveTypeId" TEXT NOT NULL,
    "fromDate" DATE NOT NULL,
    "toDate" DATE NOT NULL,
    "half" BOOLEAN NOT NULL DEFAULT false,
    "days" DECIMAL(5,1) NOT NULL,
    "note" VARCHAR(200),
    "status" VARCHAR(9) NOT NULL DEFAULT 'PENDING',
    "requestedById" TEXT NOT NULL,
    "requestedByName" TEXT NOT NULL,
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leave_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "leave_requests_workspaceId_status_idx" ON "leave_requests"("workspaceId", "status");
CREATE INDEX "leave_requests_employeeId_fromDate_idx" ON "leave_requests"("employeeId", "fromDate");
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_leaveTypeId_fkey" FOREIGN KEY ("leaveTypeId") REFERENCES "leave_types"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Money employees spent for the business and claim back, with photos of the bills.
CREATE TABLE "expense_claims" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "number" VARCHAR(20) NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "status" VARCHAR(9) NOT NULL DEFAULT 'DRAFT',
    "total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "approvedTotal" DECIMAL(18,2),
    "submittedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" VARCHAR(500),
    "transactionId" TEXT,
    "paymentId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "expense_claims_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "expense_claim_lines" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "lineNo" SMALLINT NOT NULL,
    "date" DATE NOT NULL,
    "description" VARCHAR(200) NOT NULL,
    "categoryId" TEXT,
    "amount" DECIMAL(18,2) NOT NULL,
    "approvedAmount" DECIMAL(18,2),
    "accountId" TEXT,

    CONSTRAINT "expense_claim_lines_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "expense_receipts" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "contentType" VARCHAR(40) NOT NULL,
    "size" INTEGER NOT NULL,
    "digest" VARCHAR(64) NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expense_receipts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "expense_claims_transactionId_key" ON "expense_claims"("transactionId");
CREATE INDEX "expense_claims_workspaceId_status_idx" ON "expense_claims"("workspaceId", "status");
CREATE INDEX "expense_claims_employeeId_idx" ON "expense_claims"("employeeId");
CREATE INDEX "expense_claims_paymentId_idx" ON "expense_claims"("paymentId");
CREATE UNIQUE INDEX "expense_claims_workspaceId_number_key" ON "expense_claims"("workspaceId", "number");
CREATE UNIQUE INDEX "expense_claim_lines_claimId_lineNo_key" ON "expense_claim_lines"("claimId", "lineNo");
CREATE INDEX "expense_receipts_workspaceId_digest_idx" ON "expense_receipts"("workspaceId", "digest");
CREATE UNIQUE INDEX "expense_receipts_claimId_digest_key" ON "expense_receipts"("claimId", "digest");
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "expense_claim_lines" ADD CONSTRAINT "expense_claim_lines_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expense_claim_lines" ADD CONSTRAINT "expense_claim_lines_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "expense_claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expense_claim_lines" ADD CONSTRAINT "expense_claim_lines_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "account_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "expense_claim_lines" ADD CONSTRAINT "expense_claim_lines_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "expense_receipts" ADD CONSTRAINT "expense_receipts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expense_receipts" ADD CONSTRAINT "expense_receipts_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "expense_claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What failed on this site: the same failure is one row with a count.
CREATE TABLE "app_problems" (
    "id" TEXT NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "source" VARCHAR(8) NOT NULL,
    "message" VARCHAR(500) NOT NULL,
    "detail" TEXT,
    "path" VARCHAR(200),
    "digest" VARCHAR(64),
    "workspaceId" TEXT,
    "userId" TEXT,
    "version" VARCHAR(40),
    "count" INTEGER NOT NULL DEFAULT 1,
    "status" VARCHAR(5) NOT NULL DEFAULT 'OPEN',
    "firstAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fixedAt" TIMESTAMP(3),
    "fixedByName" TEXT,
    "emailedAt" TIMESTAMP(3),

    CONSTRAINT "app_problems_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "app_problems_fingerprint_key" ON "app_problems"("fingerprint");
CREATE INDEX "app_problems_status_lastAt_idx" ON "app_problems"("status", "lastAt");
