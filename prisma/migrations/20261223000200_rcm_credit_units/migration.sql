-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "creditDays" SMALLINT,
ADD COLUMN     "creditLimit" DECIMAL(18,2);

-- AlterTable
ALTER TABLE "invoice_lines" ADD COLUMN     "unitFactor" DECIMAL(18,6) NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "stock_items" ADD COLUMN     "altFactor" DECIMAL(18,6),
ADD COLUMN     "altUnit" VARCHAR(3);

-- AlterTable
ALTER TABLE "trade_document_lines" ADD COLUMN     "unitFactor" DECIMAL(18,6) NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "reverseCharge" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "selfInvoiceNumber" VARCHAR(20);
