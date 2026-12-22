-- Milestone 15: salary TDS declarations, Form 16 and the quarterly salary TDS return.

-- The business's TAN, for TDS certificates and returns.
ALTER TABLE "invoice_profiles" ADD COLUMN "tan" VARCHAR(10);

-- How income tax treats a pay component (HRA is partly exempt under the old regime).
ALTER TABLE "pay_components" ADD COLUMN "taxHead" VARCHAR(8);
UPDATE "pay_components" SET "taxHead" = 'HRA' WHERE kind = 'EARNING' AND (name ILIKE 'house rent%' OR name ILIKE 'HRA%');

-- The challan of a salary TDS deposit.
ALTER TABLE "pay_run_payments" ADD COLUMN "bsrCode" VARCHAR(7),
ADD COLUMN "challanSerial" VARCHAR(5);

-- Who signs Form 16, and the employer's TDS officer.
ALTER TABLE "payroll_settings" ADD COLUMN "citTds" VARCHAR(200),
ADD COLUMN "tdsSignatory" VARCHAR(120),
ADD COLUMN "tdsSignatoryFather" VARCHAR(120),
ADD COLUMN "tdsSignatoryRole" VARCHAR(80);

-- What each employee declares for a tax year.
CREATE TABLE "employee_tax_years" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "taxYear" INTEGER NOT NULL,
    "regime" VARCHAR(3) NOT NULL DEFAULT 'NEW',
    "rentPaid" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "metro" BOOLEAN NOT NULL DEFAULT false,
    "landlordPan" VARCHAR(10),
    "homeLoanInterest" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "lender" VARCHAR(120),
    "investments" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "npsOwn" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "health" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "otherDeductions" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "otherIncome" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "previousSalary" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "previousTds" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "employee_tax_years_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "employee_tax_years_workspaceId_taxYear_idx" ON "employee_tax_years"("workspaceId", "taxYear");
CREATE UNIQUE INDEX "employee_tax_years_employeeId_taxYear_key" ON "employee_tax_years"("employeeId", "taxYear");
ALTER TABLE "employee_tax_years" ADD CONSTRAINT "employee_tax_years_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "employee_tax_years" ADD CONSTRAINT "employee_tax_years_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
