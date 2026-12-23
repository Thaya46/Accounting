-- Milestone 22: leave and attendance, yearly bonus, gratuity, and bank files that pay salaries.

ALTER TABLE "payroll_settings"
    ADD COLUMN "weeklyOffs" INTEGER[] NOT NULL DEFAULT ARRAY[0]::INTEGER[],
    ADD COLUMN "altSaturdays" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "leaveYearStart" SMALLINT NOT NULL DEFAULT 1,
    ADD COLUMN "leaveFrom" DATE,
    ADD COLUMN "leaveDivisor" SMALLINT NOT NULL DEFAULT 26,
    ADD COLUMN "bonusEligibility" DECIMAL(12,2) NOT NULL DEFAULT 21000,
    ADD COLUMN "bonusCeiling" DECIMAL(12,2) NOT NULL DEFAULT 7000,
    ADD COLUMN "bonusMinimumWage" DECIMAL(12,2),
    ADD COLUMN "gratuityCeiling" DECIMAL(12,2) NOT NULL DEFAULT 2000000;
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_leave" CHECK ("leaveYearStart" BETWEEN 1 AND 12 AND "leaveDivisor" BETWEEN 20 AND 31);

-- The full account number is kept encrypted, for the bank file only; the last four characters are what people see.
ALTER TABLE "employees"
    ADD COLUMN "accountNumberEnc" TEXT,
    ADD COLUMN "fixedTerm" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "gratuity" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN "exitReason" VARCHAR(10);
ALTER TABLE "employees" ADD CONSTRAINT "employees_exit_reason" CHECK ("exitReason" IS NULL OR "exitReason" IN ('RESIGNED', 'RETIRED', 'TERMINATED', 'DISMISSED', 'CONTRACT', 'DEATH', 'DISABLED'));

-- The part of the month's gross that income tax leaves out (gratuity, leave encashment on retirement).
ALTER TABLE "pay_run_lines" ADD COLUMN "exempt" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "leave_types" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "code" VARCHAR(6) NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "paid" BOOLEAN NOT NULL DEFAULT true,
    "accrual" VARCHAR(7) NOT NULL,
    "days" DECIMAL(5,1) NOT NULL DEFAULT 0,
    "workedPer" SMALLINT NOT NULL DEFAULT 20,
    "minWorked" SMALLINT NOT NULL DEFAULT 180,
    "carryLimit" DECIMAL(5,1),
    "encashable" BOOLEAN NOT NULL DEFAULT false,
    "countOffs" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leave_types_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "leave_types_accrual" CHECK ("accrual" IN ('WORKED', 'YEARLY', 'MONTHLY', 'NONE')),
    CONSTRAINT "leave_types_amounts" CHECK ("days" >= 0 AND "workedPer" BETWEEN 1 AND 366 AND "minWorked" BETWEEN 0 AND 366 AND ("carryLimit" IS NULL OR "carryLimit" >= 0))
);

-- CreateTable
CREATE TABLE "holidays" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "name" VARCHAR(80) NOT NULL,

    CONSTRAINT "holidays_pkey" PRIMARY KEY ("id")
);

-- One row for a day someone was not at work, or only for half of it. No row: at work, a weekly off or a holiday.
CREATE TABLE "attendance_days" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "leaveTypeId" TEXT,
    "leave" DECIMAL(2,1) NOT NULL DEFAULT 0,
    "absent" DECIMAL(2,1) NOT NULL DEFAULT 0,
    "note" VARCHAR(200),
    "markedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_days_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "attendance_days_parts" CHECK ("leave" IN (0, 0.5, 1) AND "absent" IN (0, 0.5, 1) AND "leave" + "absent" BETWEEN 0.5 AND 1 AND ("leaveTypeId" IS NOT NULL) = ("leave" > 0))
);

-- Changes to a leave balance other than leave taken.
CREATE TABLE "leave_entries" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "leaveTypeId" TEXT NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "date" DATE NOT NULL,
    "days" DECIMAL(5,1) NOT NULL,
    "note" VARCHAR(200),
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leave_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "leave_entries_kind" CHECK ("kind" IN ('OPENING', 'ADJUST', 'ENCASHED') AND ("kind" <> 'ENCASHED' OR "days" > 0))
);

-- CreateTable
CREATE TABLE "bonus_runs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "rate" DECIMAL(5,2) NOT NULL,
    "payMonth" DATE,
    "provisionTxnId" TEXT,
    "provided" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "advanceTxnId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bonus_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bonus_runs_rate" CHECK ("rate" BETWEEN 8.33 AND 20 AND "provided" >= 0)
);

-- CreateTable
CREATE TABLE "bonus_lines" (
    "id" TEXT NOT NULL,
    "bonusRunId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "worked" DECIMAL(5,1) NOT NULL,
    "earned" DECIMAL(12,2) NOT NULL,
    "wages" DECIMAL(12,2) NOT NULL,
    "reason" VARCHAR(200),
    "inputs" JSONB NOT NULL,
    "bonus" DECIMAL(12,2) NOT NULL,
    "paidEarlier" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "payable" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "bonus_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bonus_lines_amounts" CHECK ("bonus" >= 0 AND "paidEarlier" >= 0 AND "payable" >= 0)
);

-- CreateTable
CREATE TABLE "gratuity_provisions" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "asOf" DATE NOT NULL,
    "scope" VARCHAR(6) NOT NULL,
    "liability" DECIMAL(14,2) NOT NULL,
    "change" DECIMAL(14,2) NOT NULL,
    "transactionId" TEXT,
    "rows" JSONB NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gratuity_provisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "gratuity_provisions_scope" CHECK ("scope" IN ('ALL', 'VESTED'))
);

-- One-off pay added to a month's salaries: the year's bonus, leave encashed, gratuity.
CREATE TABLE "pay_extras" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "exempt" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "details" JSONB,
    "bonusRunId" TEXT,
    "leaveEntryId" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pay_extras_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pay_extras_kind" CHECK ("kind" IN ('BONUS', 'LEAVE', 'GRATUITY')),
    CONSTRAINT "pay_extras_amounts" CHECK ("amount" > 0 AND "exempt" >= 0 AND "exempt" <= "amount")
);

-- The company's own bank accounts that salaries are paid from.
CREATE TABLE "paying_accounts" (
    "accountId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "numberEnc" TEXT NOT NULL,
    "last4" VARCHAR(4) NOT NULL,
    "ifsc" VARCHAR(11) NOT NULL,
    "layout" VARCHAR(40),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "paying_accounts_pkey" PRIMARY KEY ("accountId")
);

-- The columns a bank wants in its upload file.
CREATE TABLE "bank_file_layouts" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "spec" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bank_file_layouts_pkey" PRIMARY KEY ("id")
);

-- A file made to pay salaries (or a bonus). Its content is encrypted: it holds account numbers.
CREATE TABLE "salary_bank_files" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "payRunId" TEXT,
    "bonusRunId" TEXT,
    "accountId" TEXT NOT NULL,
    "payDate" DATE NOT NULL,
    "layoutName" VARCHAR(60) NOT NULL,
    "fileName" VARCHAR(120) NOT NULL,
    "content" TEXT NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "status" VARCHAR(9) NOT NULL DEFAULT 'CREATED',
    "transactionId" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "salary_bank_files_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "salary_bank_files_status" CHECK ("status" IN ('CREATED', 'PAID', 'CANCELLED')),
    CONSTRAINT "salary_bank_files_source" CHECK (("payRunId" IS NULL) <> ("bonusRunId" IS NULL))
);

-- CreateTable
CREATE TABLE "salary_bank_file_lines" (
    "id" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "accountLast4" VARCHAR(4) NOT NULL,

    CONSTRAINT "salary_bank_file_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "salary_bank_file_lines_amount" CHECK ("amount" > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "leave_types_workspaceId_code_key" ON "leave_types"("workspaceId", "code");
CREATE UNIQUE INDEX "holidays_workspaceId_date_key" ON "holidays"("workspaceId", "date");
CREATE UNIQUE INDEX "attendance_days_employeeId_date_key" ON "attendance_days"("employeeId", "date");
CREATE INDEX "attendance_days_workspaceId_date_idx" ON "attendance_days"("workspaceId", "date");
CREATE INDEX "leave_entries_workspaceId_employeeId_idx" ON "leave_entries"("workspaceId", "employeeId");
CREATE UNIQUE INDEX "leave_entries_one_opening" ON "leave_entries"("employeeId", "leaveTypeId") WHERE "kind" = 'OPENING';
CREATE UNIQUE INDEX "bonus_runs_workspaceId_year_key" ON "bonus_runs"("workspaceId", "year");
CREATE UNIQUE INDEX "bonus_runs_provisionTxnId_key" ON "bonus_runs"("provisionTxnId");
CREATE UNIQUE INDEX "bonus_runs_advanceTxnId_key" ON "bonus_runs"("advanceTxnId");
CREATE UNIQUE INDEX "bonus_lines_bonusRunId_employeeId_key" ON "bonus_lines"("bonusRunId", "employeeId");
CREATE INDEX "bonus_lines_employeeId_idx" ON "bonus_lines"("employeeId");
CREATE UNIQUE INDEX "gratuity_provisions_transactionId_key" ON "gratuity_provisions"("transactionId");
CREATE INDEX "gratuity_provisions_workspaceId_asOf_idx" ON "gratuity_provisions"("workspaceId", "asOf");
CREATE UNIQUE INDEX "pay_extras_leaveEntryId_key" ON "pay_extras"("leaveEntryId");
CREATE UNIQUE INDEX "pay_extras_bonusRunId_employeeId_key" ON "pay_extras"("bonusRunId", "employeeId");
CREATE INDEX "pay_extras_workspaceId_month_idx" ON "pay_extras"("workspaceId", "month");
CREATE INDEX "pay_extras_employeeId_idx" ON "pay_extras"("employeeId");
CREATE INDEX "paying_accounts_workspaceId_idx" ON "paying_accounts"("workspaceId");
CREATE UNIQUE INDEX "bank_file_layouts_workspaceId_name_key" ON "bank_file_layouts"("workspaceId", "name");
CREATE UNIQUE INDEX "salary_bank_files_transactionId_key" ON "salary_bank_files"("transactionId");
CREATE INDEX "salary_bank_files_workspaceId_payRunId_idx" ON "salary_bank_files"("workspaceId", "payRunId");
CREATE INDEX "salary_bank_files_bonusRunId_idx" ON "salary_bank_files"("bonusRunId");
CREATE UNIQUE INDEX "salary_bank_file_lines_fileId_employeeId_key" ON "salary_bank_file_lines"("fileId", "employeeId");
CREATE INDEX "salary_bank_file_lines_employeeId_idx" ON "salary_bank_file_lines"("employeeId");

-- AddForeignKey
ALTER TABLE "leave_types" ADD CONSTRAINT "leave_types_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_days_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_days_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_days_leaveTypeId_fkey" FOREIGN KEY ("leaveTypeId") REFERENCES "leave_types"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "leave_entries" ADD CONSTRAINT "leave_entries_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "leave_entries" ADD CONSTRAINT "leave_entries_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "leave_entries" ADD CONSTRAINT "leave_entries_leaveTypeId_fkey" FOREIGN KEY ("leaveTypeId") REFERENCES "leave_types"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "bonus_runs" ADD CONSTRAINT "bonus_runs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bonus_runs" ADD CONSTRAINT "bonus_runs_provisionTxnId_fkey" FOREIGN KEY ("provisionTxnId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "bonus_runs" ADD CONSTRAINT "bonus_runs_advanceTxnId_fkey" FOREIGN KEY ("advanceTxnId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "bonus_lines" ADD CONSTRAINT "bonus_lines_bonusRunId_fkey" FOREIGN KEY ("bonusRunId") REFERENCES "bonus_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bonus_lines" ADD CONSTRAINT "bonus_lines_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "gratuity_provisions" ADD CONSTRAINT "gratuity_provisions_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "gratuity_provisions" ADD CONSTRAINT "gratuity_provisions_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "pay_extras" ADD CONSTRAINT "pay_extras_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pay_extras" ADD CONSTRAINT "pay_extras_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "pay_extras" ADD CONSTRAINT "pay_extras_bonusRunId_fkey" FOREIGN KEY ("bonusRunId") REFERENCES "bonus_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pay_extras" ADD CONSTRAINT "pay_extras_leaveEntryId_fkey" FOREIGN KEY ("leaveEntryId") REFERENCES "leave_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "paying_accounts" ADD CONSTRAINT "paying_accounts_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "paying_accounts" ADD CONSTRAINT "paying_accounts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bank_file_layouts" ADD CONSTRAINT "bank_file_layouts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "salary_bank_files" ADD CONSTRAINT "salary_bank_files_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "salary_bank_files" ADD CONSTRAINT "salary_bank_files_payRunId_fkey" FOREIGN KEY ("payRunId") REFERENCES "pay_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "salary_bank_files" ADD CONSTRAINT "salary_bank_files_bonusRunId_fkey" FOREIGN KEY ("bonusRunId") REFERENCES "bonus_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "salary_bank_files" ADD CONSTRAINT "salary_bank_files_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "salary_bank_files" ADD CONSTRAINT "salary_bank_files_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "salary_bank_file_lines" ADD CONSTRAINT "salary_bank_file_lines_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "salary_bank_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "salary_bank_file_lines" ADD CONSTRAINT "salary_bank_file_lines_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
