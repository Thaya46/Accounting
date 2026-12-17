-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "noteReason" VARCHAR(20),
ADD COLUMN     "originalTransactionId" TEXT;

-- AlterTable
ALTER TABLE "invoice_profiles" ADD COLUMN     "creditPrefix" VARCHAR(5) NOT NULL DEFAULT 'CN',
ADD COLUMN     "debitPrefix" VARCHAR(5) NOT NULL DEFAULT 'DN';

-- CreateIndex
CREATE INDEX "transactions_originalTransactionId_idx" ON "transactions"("originalTransactionId");

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_originalTransactionId_fkey" FOREIGN KEY ("originalTransactionId") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

