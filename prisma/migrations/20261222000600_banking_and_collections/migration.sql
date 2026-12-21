-- AlterTable
ALTER TABLE "workspace_settings" ADD COLUMN     "interestGraceDays" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "interestRate" DECIMAL(5,2);

-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "email" VARCHAR(160),
ADD COLUMN     "interestRate" DECIMAL(5,2),
ADD COLUMN     "phone" VARCHAR(20);

-- CreateTable
CREATE TABLE "cheque_books" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "firstNumber" INTEGER NOT NULL,
    "lastNumber" INTEGER NOT NULL,
    "label" VARCHAR(60),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cheque_books_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cheque_layouts" (
    "accountId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "layout" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cheque_layouts_pkey" PRIMARY KEY ("accountId")
);

-- CreateTable
CREATE TABLE "cheques" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "direction" VARCHAR(8) NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "partyAccountId" TEXT NOT NULL,
    "bookId" TEXT,
    "number" VARCHAR(10) NOT NULL,
    "chequeDate" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "payee" VARCHAR(120) NOT NULL,
    "drawnOn" VARCHAR(80),
    "billRef" VARCHAR(100),
    "narration" VARCHAR(200),
    "accountPayee" BOOLEAN NOT NULL DEFAULT true,
    "status" VARCHAR(10) NOT NULL,
    "transactionId" TEXT,
    "depositedOn" DATE,
    "clearedOn" DATE,
    "bouncedOn" DATE,
    "cancelledOn" DATE,
    "reason" VARCHAR(160),
    "bounceTransactionId" TEXT,
    "printedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cheques_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_statements" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "fileName" VARCHAR(200) NOT NULL,
    "fromDate" DATE NOT NULL,
    "toDate" DATE NOT NULL,
    "closingBalance" DECIMAL(18,2),
    "lineCount" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_statements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_statement_lines" (
    "id" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "description" VARCHAR(300) NOT NULL,
    "reference" VARCHAR(60),
    "amount" DECIMAL(18,2) NOT NULL,
    "balance" DECIMAL(18,2),
    "fingerprint" VARCHAR(64) NOT NULL,
    "status" VARCHAR(9) NOT NULL DEFAULT 'UNMATCHED',
    "journalLineId" TEXT,
    "transactionId" TEXT,

    CONSTRAINT "bank_statement_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "interest_charges" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "fromDate" DATE NOT NULL,
    "toDate" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "transactionId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "interest_charges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_reminders" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "toEmail" VARCHAR(160) NOT NULL,
    "overdue" DECIMAL(18,2) NOT NULL,
    "bills" INTEGER NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "error" VARCHAR(300),
    "sentById" TEXT NOT NULL,
    "sentByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cheque_books_workspaceId_accountId_idx" ON "cheque_books"("workspaceId", "accountId");

-- CreateIndex
CREATE INDEX "cheque_layouts_workspaceId_idx" ON "cheque_layouts"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "cheques_transactionId_key" ON "cheques"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "cheques_bounceTransactionId_key" ON "cheques"("bounceTransactionId");

-- CreateIndex
CREATE INDEX "cheques_workspaceId_status_idx" ON "cheques"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "cheques_workspaceId_chequeDate_idx" ON "cheques"("workspaceId", "chequeDate");

-- CreateIndex
CREATE INDEX "cheques_workspaceId_bankAccountId_number_idx" ON "cheques"("workspaceId", "bankAccountId", "number");

-- CreateIndex
CREATE INDEX "bank_statements_workspaceId_accountId_idx" ON "bank_statements"("workspaceId", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_lines_journalLineId_key" ON "bank_statement_lines"("journalLineId");

-- CreateIndex
CREATE INDEX "bank_statement_lines_statementId_idx" ON "bank_statement_lines"("statementId");

-- CreateIndex
CREATE INDEX "bank_statement_lines_workspaceId_accountId_date_idx" ON "bank_statement_lines"("workspaceId", "accountId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_lines_accountId_fingerprint_key" ON "bank_statement_lines"("accountId", "fingerprint");

-- CreateIndex
CREATE UNIQUE INDEX "interest_charges_transactionId_key" ON "interest_charges"("transactionId");

-- CreateIndex
CREATE INDEX "interest_charges_workspaceId_accountId_idx" ON "interest_charges"("workspaceId", "accountId");

-- CreateIndex
CREATE INDEX "payment_reminders_workspaceId_accountId_createdAt_idx" ON "payment_reminders"("workspaceId", "accountId", "createdAt");

-- AddForeignKey
ALTER TABLE "cheque_books" ADD CONSTRAINT "cheque_books_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cheque_books" ADD CONSTRAINT "cheque_books_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cheque_layouts" ADD CONSTRAINT "cheque_layouts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cheque_layouts" ADD CONSTRAINT "cheque_layouts_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cheques" ADD CONSTRAINT "cheques_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cheques" ADD CONSTRAINT "cheques_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cheques" ADD CONSTRAINT "cheques_partyAccountId_fkey" FOREIGN KEY ("partyAccountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cheques" ADD CONSTRAINT "cheques_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "cheque_books"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cheques" ADD CONSTRAINT "cheques_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cheques" ADD CONSTRAINT "cheques_bounceTransactionId_fkey" FOREIGN KEY ("bounceTransactionId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "bank_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_journalLineId_fkey" FOREIGN KEY ("journalLineId") REFERENCES "journal_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "interest_charges" ADD CONSTRAINT "interest_charges_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "interest_charges" ADD CONSTRAINT "interest_charges_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "interest_charges" ADD CONSTRAINT "interest_charges_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_reminders" ADD CONSTRAINT "payment_reminders_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_reminders" ADD CONSTRAINT "payment_reminders_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- An issued cheque's number can be used once per bank account (received cheques come from many banks).
CREATE UNIQUE INDEX "cheques_issued_number_key" ON "cheques"("bankAccountId", "number") WHERE "direction" = 'ISSUED';
