import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { BACKUP_TABLES, BackupFileError, packBackup, unpackBackup, type BackupBody } from "@/lib/workspaces/backup";

const body = (): BackupBody => ({
  format: "bizacc-backup", version: 1, createdAt: "2026-12-22T10:00:00.000Z", createdBy: { name: "A", email: null },
  source: { workspaceId: "cabcdefghijklmnopqrstuvwx", code: "ABC", name: "ABC", companyName: "ABC Pvt Ltd" },
  workspace: {}, users: [], permissions: [], tables: { Account: { fields: ["id", "name"], rows: [["c0000000000000000000000001", "Cash"]] } },
});

describe("workspace backup file", () => {
  it("reads back what it wrote", () => {
    expect(unpackBackup(packBackup(body())).tables.Account.rows[0][1]).toBe("Cash");
  });

  it("refuses a changed file", () => {
    const file = packBackup(body());
    file[file.length - 3] ^= 1;
    expect(() => unpackBackup(file)).toThrow(BackupFileError);
  });

  it("refuses a file that isn't a backup", () => {
    expect(() => unpackBackup(Buffer.from("hello"))).toThrow(/isn't a BIZACC backup/);
  });

  it("refuses a backup from a newer version", () => {
    expect(() => unpackBackup(packBackup({ ...body(), version: 99 }))).toThrow(/newer version/);
  });
});

describe("backup tables", () => {
  const names = BACKUP_TABLES.map((t) => t.model);
  it("covers the books, payroll, GST and the audit trail", () => {
    for (const m of ["Account", "Transaction", "JournalEntry", "JournalLine", "StockItem", "Employee", "PayRunLine", "GstReturn", "Gstr1Filing", "AuditEvent", "TransactionDocument", "RolePermission"]) expect(names).toContain(m);
  });
  it("leaves out sessions, invitations, support visits and other workspaces' data", () => {
    for (const m of ["Workspace", "User", "Session", "WorkspaceInvitation", "SupportVisit", "BackupFile", "Permission"]) expect(names).not.toContain(m);
  });
  it("puts each table after the tables it points to", () => {
    const at = (m: string) => names.indexOf(m);
    expect(at("WorkspaceSettings")).toBe(0);
    expect(at("Account")).toBeLessThan(at("JournalLine"));
    expect(at("JournalEntry")).toBeLessThan(at("JournalLine"));
    expect(at("Transaction")).toBeLessThan(at("TransactionDocument"));
  });
});
