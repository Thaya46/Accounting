-- Opening balances bill by bill: a bill reference without a voucher, in effect from the opening date.
ALTER TABLE "bill_allocations" ALTER COLUMN "transactionId" DROP NOT NULL;
ALTER TABLE "bill_allocations" ADD COLUMN "billDate" DATE, ADD COLUMN "openingDate" DATE;

-- Either a voucher's reference, or an opening bill with its own dates.
ALTER TABLE "bill_allocations" ADD CONSTRAINT "bill_allocations_voucher_or_opening" CHECK (
  ("transactionId" IS NOT NULL AND "openingDate" IS NULL)
  OR ("transactionId" IS NULL AND "openingDate" IS NOT NULL AND "billDate" IS NOT NULL AND "type" = 'NEW_REF' AND "amount" > 0 AND "currency" IS NULL)
);

CREATE INDEX "bill_allocations_transactionId_idx" ON "bill_allocations"("transactionId");

-- The voucher check only applies when there is a voucher.
CREATE OR REPLACE FUNCTION vl_check_bill_allocation_workspace() RETURNS trigger AS $$
BEGIN
  IF NEW."transactionId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "transactions" WHERE "id" = NEW."transactionId" AND "workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'bill allocation transaction belongs to a different workspace';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "accounts" WHERE "id" = NEW."accountId" AND "workspaceId" = NEW."workspaceId") THEN
    RAISE EXCEPTION 'bill allocation account belongs to a different workspace';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- A cheque can settle several bills: [{"ref": "INV-1", "amount": "100.00"}, ...]. billRef keeps their numbers to show.
ALTER TABLE "cheques" ADD COLUMN "bills" JSONB;
