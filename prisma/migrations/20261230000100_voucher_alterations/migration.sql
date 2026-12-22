-- CreateTable
CREATE TABLE "transaction_versions" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "journalEntryId" TEXT NOT NULL,
    "cancelEntryId" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "changes" JSONB NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "alteredById" TEXT NOT NULL,
    "alteredByName" TEXT NOT NULL,
    "alteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transaction_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transaction_versions_journalEntryId_key" ON "transaction_versions"("journalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "transaction_versions_cancelEntryId_key" ON "transaction_versions"("cancelEntryId");

-- CreateIndex
CREATE INDEX "transaction_versions_workspaceId_alteredAt_idx" ON "transaction_versions"("workspaceId", "alteredAt");

-- CreateIndex
CREATE UNIQUE INDEX "transaction_versions_transactionId_version_key" ON "transaction_versions"("transactionId", "version");

-- AddForeignKey
ALTER TABLE "transaction_versions" ADD CONSTRAINT "transaction_versions_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_versions" ADD CONSTRAINT "transaction_versions_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_versions" ADD CONSTRAINT "transaction_versions_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_versions" ADD CONSTRAINT "transaction_versions_cancelEntryId_fkey" FOREIGN KEY ("cancelEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_versions" ADD CONSTRAINT "transaction_versions_alteredById_fkey" FOREIGN KEY ("alteredById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Voucher history is append-only, and each version records an entry and the entry that cancelled it.
CREATE OR REPLACE FUNCTION vl_guard_transaction_version() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'voucher history is append-only';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM "journal_entries" e
       WHERE e."id" = NEW."cancelEntryId" AND e."workspaceId" = NEW."workspaceId" AND e."reversesEntryId" = NEW."journalEntryId") THEN
    RAISE EXCEPTION 'a voucher version must record the entry that cancelled it';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "transactions" t WHERE t."id" = NEW."transactionId" AND t."workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'voucher version belongs to a different workspace';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "transaction_versions_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "transaction_versions"
  FOR EACH ROW EXECUTE FUNCTION vl_guard_transaction_version();

-- A posted voucher stays immutable, except that it can be altered: its entry is first recorded as an
-- earlier version (cancelled by an entry of the same date), and it then points at a new entry.
CREATE OR REPLACE FUNCTION vl_guard_transaction() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" IN ('POSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'posted transactions cannot be deleted; reverse them instead';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."createdById" <> OLD."createdById" OR NEW."createdByName" <> OLD."createdByName"
       OR NEW."createdAt" <> OLD."createdAt" OR NEW."workspaceId" <> OLD."workspaceId" OR NEW."number" <> OLD."number" THEN
      RAISE EXCEPTION 'transaction attribution is immutable (created by / created at / workspace)';
    END IF;
    IF OLD."status" IN ('POSTED', 'REVERSED') AND (
         NEW."amount" <> OLD."amount" OR NEW."date" <> OLD."date" OR NEW."type" <> OLD."type"
         OR NEW."debitAccountId" IS DISTINCT FROM OLD."debitAccountId"
         OR NEW."creditAccountId" IS DISTINCT FROM OLD."creditAccountId"
         OR NEW."journalEntryId" IS DISTINCT FROM OLD."journalEntryId") THEN
      IF NOT (OLD."status" = 'POSTED' AND NEW."status" = 'POSTED'
              AND OLD."journalEntryId" IS NOT NULL AND NEW."journalEntryId" IS NOT NULL
              AND NEW."journalEntryId" <> OLD."journalEntryId"
              AND EXISTS (SELECT 1 FROM "transaction_versions" v WHERE v."transactionId" = OLD."id" AND v."journalEntryId" = OLD."journalEntryId")
              AND NOT EXISTS (SELECT 1 FROM "transaction_versions" v WHERE v."journalEntryId" = NEW."journalEntryId")
              AND EXISTS (SELECT 1 FROM "journal_entries" e WHERE e."id" = NEW."journalEntryId" AND e."workspaceId" = NEW."workspaceId" AND e."type" <> 'REVERSAL')) THEN
        RAISE EXCEPTION 'posted transactions are immutable; use a reversal or adjustment entry';
      END IF;
    END IF;
  END IF;

  IF NEW."debitAccountId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "accounts" WHERE "id" = NEW."debitAccountId" AND "workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'debit account belongs to a different workspace';
  END IF;
  IF NEW."creditAccountId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "accounts" WHERE "id" = NEW."creditAccountId" AND "workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'credit account belongs to a different workspace';
  END IF;
  IF NEW."categoryId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "account_categories" WHERE "id" = NEW."categoryId" AND "workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'category belongs to a different workspace';
  END IF;
  IF NEW."partyLedgerId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "accounts" WHERE "id" = NEW."partyLedgerId" AND "workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'party ledger belongs to a different workspace';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
