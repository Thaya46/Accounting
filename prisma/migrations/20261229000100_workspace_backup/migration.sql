-- Workspace backup and restore (milestone 18).

-- Backups on their way to or from the browser, sent in parts and kept for an hour.
CREATE TABLE "backup_files" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "purpose" VARCHAR(8) NOT NULL,
    "fileName" VARCHAR(160) NOT NULL,
    "size" INTEGER NOT NULL DEFAULT 0,
    "data" BYTEA NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "backup_files_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "backup_files_expiresAt_idx" ON "backup_files"("expiresAt");

-- Downloading a full backup has its own permission, given to every workspace admin role.
INSERT INTO "permissions" ("id", "key", "label", "description")
VALUES ('perm_data_backup', 'DATA_BACKUP', 'Back Up Data', 'Download a full backup of the workspace, including payroll, attachments and the audit trail.')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."isAdmin" = true AND p."key" = 'DATA_BACKUP'
ON CONFLICT DO NOTHING;
