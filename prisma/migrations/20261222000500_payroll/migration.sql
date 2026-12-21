-- CreateTable
CREATE TABLE "payroll_settings" (
    "workspaceId" TEXT NOT NULL,
    "ptState" VARCHAR(2),
    "ptSlabs" JSONB,
    "pfCeiling" DECIMAL(12,2) NOT NULL DEFAULT 25000,
    "wageRule50" BOOLEAN NOT NULL DEFAULT true,
    "pfAdminRate" DECIMAL(5,2) NOT NULL DEFAULT 0.5,
    "edliRate" DECIMAL(5,2) NOT NULL DEFAULT 0.5,
    "esiCeiling" DECIMAL(12,2) NOT NULL DEFAULT 21000,
    "esiEmployeeRate" DECIMAL(5,2) NOT NULL DEFAULT 0.75,
    "esiEmployerRate" DECIMAL(5,2) NOT NULL DEFAULT 3.25,
    "pfCode" VARCHAR(30),
    "esiCode" VARCHAR(30),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payroll_settings_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "pay_components" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "kind" VARCHAR(9) NOT NULL,
    "isWage" BOOLEAN NOT NULL DEFAULT false,
    "prorate" BOOLEAN NOT NULL DEFAULT true,
    "variable" BOOLEAN NOT NULL DEFAULT false,
    "ledgerId" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pay_components_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employees" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "designation" VARCHAR(80),
    "department" VARCHAR(80),
    "gender" VARCHAR(1),
    "dateOfBirth" DATE,
    "joinDate" DATE NOT NULL,
    "leaveDate" DATE,
    "pan" VARCHAR(10),
    "uan" VARCHAR(12),
    "esiNumber" VARCHAR(17),
    "bankName" VARCHAR(80),
    "ifsc" VARCHAR(11),
    "accountLast4" VARCHAR(4),
    "pf" BOOLEAN NOT NULL DEFAULT true,
    "pfFullWages" BOOLEAN NOT NULL DEFAULT false,
    "eps" BOOLEAN NOT NULL DEFAULT true,
    "esi" BOOLEAN NOT NULL DEFAULT false,
    "pt" BOOLEAN NOT NULL DEFAULT true,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "employees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee_salaries" (
    "employeeId" TEXT NOT NULL,
    "componentId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "employee_salaries_pkey" PRIMARY KEY ("employeeId","componentId")
);

-- CreateTable
CREATE TABLE "pay_runs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "status" VARCHAR(8) NOT NULL DEFAULT 'DRAFT',
    "transactionId" TEXT,
    "pfAdmin" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "edli" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "postedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pay_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pay_run_lines" (
    "id" TEXT NOT NULL,
    "payRunId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "designation" VARCHAR(80),
    "days" INTEGER NOT NULL,
    "paidDays" DECIMAL(4,1) NOT NULL,
    "inputs" JSONB NOT NULL,
    "earnings" JSONB NOT NULL,
    "deductions" JSONB NOT NULL,
    "gross" DECIMAL(12,2) NOT NULL,
    "pfWages" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "epsWages" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "edliWages" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "pfEmployee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "epsEmployer" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "epfEmployer" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "esiWages" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "esiEmployee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "esiEmployer" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "pt" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "tds" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "tdsSuggested" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "otherDeductions" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "net" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "pay_run_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pay_run_payments" (
    "id" TEXT NOT NULL,
    "payRunId" TEXT NOT NULL,
    "head" VARCHAR(4) NOT NULL,
    "transactionId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pay_run_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pay_components_workspaceId_name_key" ON "pay_components"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "employees_workspaceId_isActive_idx" ON "employees"("workspaceId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "employees_workspaceId_code_key" ON "employees"("workspaceId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "pay_runs_transactionId_key" ON "pay_runs"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "pay_runs_workspaceId_month_key" ON "pay_runs"("workspaceId", "month");

-- CreateIndex
CREATE INDEX "pay_run_lines_employeeId_idx" ON "pay_run_lines"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "pay_run_lines_payRunId_employeeId_key" ON "pay_run_lines"("payRunId", "employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "pay_run_payments_transactionId_key" ON "pay_run_payments"("transactionId");

-- CreateIndex
CREATE INDEX "pay_run_payments_payRunId_head_idx" ON "pay_run_payments"("payRunId", "head");

-- AddForeignKey
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pay_components" ADD CONSTRAINT "pay_components_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pay_components" ADD CONSTRAINT "pay_components_ledgerId_fkey" FOREIGN KEY ("ledgerId") REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_salaries" ADD CONSTRAINT "employee_salaries_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_salaries" ADD CONSTRAINT "employee_salaries_componentId_fkey" FOREIGN KEY ("componentId") REFERENCES "pay_components"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pay_run_lines" ADD CONSTRAINT "pay_run_lines_payRunId_fkey" FOREIGN KEY ("payRunId") REFERENCES "pay_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pay_run_lines" ADD CONSTRAINT "pay_run_lines_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pay_run_payments" ADD CONSTRAINT "pay_run_payments_payRunId_fkey" FOREIGN KEY ("payRunId") REFERENCES "pay_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pay_run_payments" ADD CONSTRAINT "pay_run_payments_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Payroll has its own permission, given to every workspace admin role.
INSERT INTO "permissions" ("id", "key", "label", "description")
VALUES ('perm_payroll_manage', 'PAYROLL_MANAGE', 'Manage Payroll', 'Employees, salaries, monthly pay runs, payslips and PF, ESI and PT files.')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."isAdmin" = true AND p."key" = 'PAYROLL_MANAGE'
ON CONFLICT DO NOTHING;
