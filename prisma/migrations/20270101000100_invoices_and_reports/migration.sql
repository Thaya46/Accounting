-- Milestone 21: delivery addresses, recurring invoices, cost centre splits, and Schedule III.

-- Goods delivered somewhere other than the customer's billing address: who receives them, and where.
ALTER TABLE "transactions" ADD COLUMN "shipToName" VARCHAR(160), ADD COLUMN "shipToGstin" VARCHAR(15), ADD COLUMN "shipToAddress" VARCHAR(400), ADD COLUMN "shipToState" VARCHAR(2);
ALTER TABLE "trade_documents" ADD COLUMN "shipToName" VARCHAR(160), ADD COLUMN "shipToGstin" VARCHAR(15), ADD COLUMN "shipToAddress" VARCHAR(400), ADD COLUMN "shipToState" VARCHAR(2);

-- Schedule III (Companies Act 2013): the heading a ledger is reported under, when not the usual one for its group; and the shares used for earnings per share.
ALTER TABLE "accounts" ADD COLUMN "scheduleHead" VARCHAR(24);
ALTER TABLE "workspace_settings" ADD COLUMN "shareCount" DECIMAL(18,0);
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_share_count" CHECK ("shareCount" IS NULL OR "shareCount" > 0);

-- CreateTable
CREATE TABLE "recurring_invoices" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "partyId" TEXT NOT NULL,
    "template" JSONB NOT NULL,
    "frequency" VARCHAR(11) NOT NULL,
    "firstDate" DATE NOT NULL,
    "nextIndex" INTEGER NOT NULL DEFAULT 0,
    "nextDate" DATE,
    "occurrences" INTEGER,
    "endDate" DATE,
    "autoCreate" BOOLEAN NOT NULL DEFAULT false,
    "emailEach" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(6) NOT NULL DEFAULT 'ACTIVE',
    "lastError" VARCHAR(500),
    "lastErrorAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recurring_invoices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recurring_invoices_frequency" CHECK ("frequency" IN ('WEEKLY', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY')),
    CONSTRAINT "recurring_invoices_status" CHECK ("status" IN ('ACTIVE', 'PAUSED', 'ENDED')),
    CONSTRAINT "recurring_invoices_counts" CHECK ("nextIndex" >= 0 AND ("occurrences" IS NULL OR "occurrences" > 0))
);

-- CreateTable
CREATE TABLE "recurring_invoice_runs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "recurringId" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "dueDate" DATE NOT NULL,
    "outcome" VARCHAR(7) NOT NULL,
    "transactionId" TEXT,
    "note" VARCHAR(500),
    "actorName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recurring_invoice_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recurring_invoice_runs_outcome" CHECK ("outcome" IN ('CREATED', 'SKIPPED'))
);

-- CreateTable
CREATE TABLE "transaction_cost_splits" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dimensionId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "transaction_cost_splits_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "transaction_cost_splits_amount" CHECK ("amount" <> 0)
);

-- CreateIndex
CREATE INDEX "recurring_invoices_workspaceId_status_nextDate_idx" ON "recurring_invoices"("workspaceId", "status", "nextDate");

-- CreateIndex
CREATE UNIQUE INDEX "recurring_invoice_runs_transactionId_key" ON "recurring_invoice_runs"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "recurring_invoice_runs_recurringId_index_key" ON "recurring_invoice_runs"("recurringId", "index");

-- CreateIndex
CREATE INDEX "transaction_cost_splits_workspaceId_dimensionId_idx" ON "transaction_cost_splits"("workspaceId", "dimensionId");

-- CreateIndex
CREATE UNIQUE INDEX "transaction_cost_splits_transactionId_accountId_dimensionId_key" ON "transaction_cost_splits"("transactionId", "accountId", "dimensionId");

-- AddForeignKey
ALTER TABLE "recurring_invoices" ADD CONSTRAINT "recurring_invoices_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_invoices" ADD CONSTRAINT "recurring_invoices_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_invoice_runs" ADD CONSTRAINT "recurring_invoice_runs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_invoice_runs" ADD CONSTRAINT "recurring_invoice_runs_recurringId_fkey" FOREIGN KEY ("recurringId") REFERENCES "recurring_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_invoice_runs" ADD CONSTRAINT "recurring_invoice_runs_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_cost_splits" ADD CONSTRAINT "transaction_cost_splits_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_cost_splits" ADD CONSTRAINT "transaction_cost_splits_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_cost_splits" ADD CONSTRAINT "transaction_cost_splits_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_cost_splits" ADD CONSTRAINT "transaction_cost_splits_dimensionId_fkey" FOREIGN KEY ("dimensionId") REFERENCES "reporting_dimensions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Records can only point to others in their own workspace.
CREATE FUNCTION vl_check_recurring_invoice() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "accounts" WHERE "id" = NEW."partyId" AND "workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'recurring invoice customer belongs to a different workspace';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "recurring_invoices_workspace" BEFORE INSERT OR UPDATE ON "recurring_invoices"
FOR EACH ROW EXECUTE FUNCTION vl_check_recurring_invoice();

CREATE FUNCTION vl_check_recurring_invoice_run() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "recurring_invoices" WHERE "id" = NEW."recurringId" AND "workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'recurring invoice run belongs to a different workspace';
  END IF;
  IF NEW."transactionId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "transactions" WHERE "id" = NEW."transactionId" AND "workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'recurring invoice voucher belongs to a different workspace';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "recurring_invoice_runs_workspace" BEFORE INSERT OR UPDATE ON "recurring_invoice_runs"
FOR EACH ROW EXECUTE FUNCTION vl_check_recurring_invoice_run();

CREATE FUNCTION vl_check_cost_split() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "transactions" WHERE "id" = NEW."transactionId" AND "workspaceId" = NEW."workspaceId")
     OR NOT EXISTS (SELECT 1 FROM "accounts" WHERE "id" = NEW."accountId" AND "workspaceId" = NEW."workspaceId")
     OR NOT EXISTS (SELECT 1 FROM "reporting_dimensions" WHERE "id" = NEW."dimensionId" AND "workspaceId" = NEW."workspaceId" AND "kind" = NEW."kind") THEN
    RAISE EXCEPTION 'invalid cost centre split for this voucher';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "transaction_cost_splits_workspace" BEFORE INSERT OR UPDATE ON "transaction_cost_splits"
FOR EACH ROW EXECUTE FUNCTION vl_check_cost_split();
