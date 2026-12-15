CREATE TABLE gst_registrations (
 id text PRIMARY KEY, "workspaceId" text NOT NULL REFERENCES workspaces(id),
 gstin text NOT NULL, "legalName" text NOT NULL, constitution text NOT NULL,
 UNIQUE ("workspaceId",gstin), UNIQUE ("workspaceId",id)
);
CREATE TABLE gst_b2b_invoices (
 "transactionId" text PRIMARY KEY REFERENCES transactions(id), "workspaceId" text NOT NULL,
 "registrationId" text NOT NULL, "recipientGstin" text NOT NULL, "recipientName" text NOT NULL,
 "placeOfSupply" text NOT NULL, "invoiceNumber" text NOT NULL, "financialYear" integer NOT NULL,
 FOREIGN KEY ("workspaceId","registrationId") REFERENCES gst_registrations("workspaceId",id),
 UNIQUE ("registrationId","financialYear","invoiceNumber")
);
CREATE FUNCTION vl_gst_invoice_workspace() RETURNS trigger AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM transactions WHERE id=NEW."transactionId" AND "workspaceId"=NEW."workspaceId") THEN
 RAISE EXCEPTION 'Invalid GST transaction workspace';
 END IF;
 RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER gst_invoice_workspace BEFORE INSERT OR UPDATE ON gst_b2b_invoices FOR EACH ROW EXECUTE FUNCTION vl_gst_invoice_workspace();
