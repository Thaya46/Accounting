ALTER TABLE workspace_settings ADD COLUMN "closedThrough" date;
CREATE FUNCTION vl_guard_closed_period() RETURNS trigger AS $$
DECLARE cutoff date;
BEGIN
  SELECT "closedThrough" INTO STRICT cutoff FROM workspace_settings
    WHERE "workspaceId"=NEW."workspaceId" FOR SHARE;
  IF NEW.date <= cutoff THEN
    RAISE EXCEPTION 'Posting period closed through %', cutoff;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER journal_period_lock BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION vl_guard_closed_period();
