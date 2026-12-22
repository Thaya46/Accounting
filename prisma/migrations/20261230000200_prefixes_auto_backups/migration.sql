-- Quotations, orders and delivery and receipt notes: their number prefixes, set in Settings.
ALTER TABLE "invoice_profiles" ADD COLUMN "quotationPrefix" VARCHAR(5) NOT NULL DEFAULT 'QT',
ADD COLUMN "salesOrderPrefix" VARCHAR(5) NOT NULL DEFAULT 'SO',
ADD COLUMN "deliveryNotePrefix" VARCHAR(5) NOT NULL DEFAULT 'DC',
ADD COLUMN "purchaseOrderPrefix" VARCHAR(5) NOT NULL DEFAULT 'PO',
ADD COLUMN "receiptNotePrefix" VARCHAR(5) NOT NULL DEFAULT 'GRN';

-- Automatic backups: how often, and how many to keep.
ALTER TABLE "workspace_settings" ADD COLUMN "autoBackup" VARCHAR(6) NOT NULL DEFAULT 'OFF',
ADD COLUMN "autoBackupKeep" INTEGER NOT NULL DEFAULT 7;
