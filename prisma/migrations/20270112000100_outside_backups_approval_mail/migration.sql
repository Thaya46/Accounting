-- Milestone 26: copies of the automatic backups outside this database, and emails about approvals.

-- When a stored backup was copied to the outside storage and where to, or why the last try failed.
ALTER TABLE "backup_files" ADD COLUMN     "outsideAt" TIMESTAMP(3),
ADD COLUMN     "outsidePath" VARCHAR(400),
ADD COLUMN     "outsideError" VARCHAR(300);

-- Emails about entries waiting for approval and about what was decided.
ALTER TABLE "workspace_settings" ADD COLUMN     "approvalEmails" BOOLEAN NOT NULL DEFAULT true;

-- The last email about approvals to this member: it covered everything up to then.
ALTER TABLE "workspace_memberships" ADD COLUMN     "approvalMailAt" TIMESTAMP(3);
