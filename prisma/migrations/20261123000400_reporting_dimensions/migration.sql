CREATE TABLE reporting_dimensions (
  id text PRIMARY KEY, "workspaceId" text NOT NULL REFERENCES workspaces(id),
  kind text NOT NULL CHECK(kind IN ('Project','Cost centre')), name text NOT NULL,
  UNIQUE ("workspaceId",kind,name)
);
CREATE TABLE transaction_dimensions (
  "transactionId" text NOT NULL REFERENCES transactions(id), kind text NOT NULL,
  "dimensionId" text NOT NULL REFERENCES reporting_dimensions(id),
  PRIMARY KEY ("transactionId",kind)
);
CREATE FUNCTION vl_check_reporting_dimension() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM transactions t JOIN reporting_dimensions d ON d."workspaceId"=t."workspaceId"
    WHERE t.id=NEW."transactionId" AND d.id=NEW."dimensionId" AND d.kind=NEW.kind) THEN
    RAISE EXCEPTION 'Invalid reporting dimension for this transaction';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER valid_transaction_dimension BEFORE INSERT OR UPDATE ON transaction_dimensions
FOR EACH ROW EXECUTE FUNCTION vl_check_reporting_dimension();
