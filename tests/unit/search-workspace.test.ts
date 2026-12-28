import { beforeEach, describe, expect, it, vi } from "vitest";

const queryRaw = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: (q: unknown) => queryRaw(q) } }));

import type { WorkspaceContext } from "@/lib/auth/workspace";
import { CATEGORY_KEYS, statusText } from "@/lib/search/categories";
import { searchIntent } from "@/lib/search/intent";
import { findHelp, findPages } from "@/lib/search/pages";
import { searchWorkspace } from "@/lib/search/workspace";
import { ALL_PERMISSIONS, type PermissionKey } from "@/lib/permissions";

const ctx = (...permissions: PermissionKey[]) =>
  ({ user: { id: "me-1" }, workspace: { id: "ws-1", timeZone: "Asia/Kolkata", fyStartMonth: 4, defaultCurrency: "INR" }, permissions: new Set(permissions) }) as unknown as WorkspaceContext;
type Sent = { text: string; values: unknown[] };
const sent = (n = 0) => queryRaw.mock.calls[n][0] as Sent;
/** The tables read, by the record they belong to. */
const reads = (q: Sent) => ["trade_documents d", "cheques q", "employees e WHERE", "audit_events", "workspace_memberships", "bill_allocations", "customers k", "import_jobs", "export_jobs", "gst_challans", "bank_statement_lines", "fixed_assets"].filter((t) => q.text.includes(`FROM ${t}`));

beforeEach(() => {
  queryRaw.mockReset();
  queryRaw.mockResolvedValue([]);
});

describe("what a person may find", () => {
  it("only their own entries without a permission to see the rest", async () => {
    await searchWorkspace(ctx(), "rent");
    const q = sent();
    expect(reads(q)).toEqual([]);
    expect(q.text).toMatch(/FROM transactions t[\s\S]*?t\."workspaceId" = \$\d+ AND t\."createdById" = \$\d+/);
    expect(q.text).toMatch(/transaction_documents f[\s\S]*?x\."createdById" = \$\d+/);
    expect(q.values).toContain("me-1");
  });
  it.each([
    ["TRANSACTION_VIEW", ["trade_documents d", "cheques q", "gst_challans"]],
    ["REPORTS_VIEW", ["bill_allocations", "fixed_assets"]],
    ["ACCOUNTS_MANAGE", ["customers k", "bank_statement_lines", "fixed_assets"]],
    ["PAYROLL_MANAGE", ["employees e WHERE"]],
    ["USERS_MANAGE", ["workspace_memberships"]],
    ["AUDIT_VIEW", ["audit_events"]],
    ["DATA_IMPORT", ["import_jobs"]],
    ["DATA_EXPORT", ["export_jobs"]],
  ] as [PermissionKey, string[]][])("%s opens its own records and no others", async (permission, tables) => {
    await searchWorkspace(ctx(permission), "rent");
    expect(reads(sent())).toEqual(tables);
  });
  it("only their own expense claims, unless they review them", async () => {
    await searchWorkspace(ctx(), "claim", { employeeId: "emp-1" });
    expect(sent().text).toMatch(/k\."employeeId" = \$\d+/);
    expect(sent().text).toContain("/me/claims/");
    await searchWorkspace(ctx("TRANSACTION_VIEW"), "claim", { employeeId: "emp-1" });
    expect(sent(1).text).toContain("k.status <> 'DRAFT'");
    expect(sent(1).text).not.toContain("/me/claims/");
    await searchWorkspace(ctx(), "claim");
    expect(sent(2).text).not.toContain("expense_claims k");
  });
  it("keeps every record to the workspace", async () => {
    await searchWorkspace(ctx(...ALL_PERMISSIONS), "rent", { employeeId: "emp-1" });
    const parts = sent().text.split(/UNION ALL\s+SELECT/);
    expect(parts.length).toBeGreaterThan(35);
    for (const part of parts) expect(part).toMatch(/"workspaceId" = \$\d+/);
  });
  it("passes what was typed as values, never as part of the statement", async () => {
    await searchWorkspace(ctx(...ALL_PERMISSIONS), `x'; drop table users; -- "a'b" 50%`);
    expect(sent().text).not.toMatch(/drop table|a'b/);
  });
});

describe("what a word stands for", () => {
  it("'sales' is every sale, not only text with the word", async () => {
    await searchWorkspace(ctx("TRANSACTION_VIEW"), "Sales today");
    expect(sent().text).toContain(`(t."voucherType" = 'SALES' OR`);
    expect(sent().values).toContain("sale");
  });
  it("asks again for any date when the day had nothing, and says so", async () => {
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ cat: "sales", what: "Sales", id: "t1", title: "Sale", sub: "", day: null, amount: null, currency: "INR", status: "POSTED", path: "/transactions/t1", n: 9, total: null, topic: true, best: 0, rn: 1 }]);
    const r = await searchWorkspace(ctx("TRANSACTION_VIEW"), "Sales today");
    expect(r.widened).toBe(true);
    expect(r.groups).toMatchObject([{ key: "sales", count: 9, hits: [{ id: "t1" }] }]);
    expect(sent(0).text).toContain("BETWEEN");
    expect(sent(1).text).not.toContain("BETWEEN");
  });
  it("shows what has some of the words when nothing has all of them", async () => {
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ cat: "stock", what: "Stock item", id: "i1", title: "Laptop", sub: "", day: null, amount: null, currency: null, status: null, path: "/inventory/items/i1", n: 1, total: null, topic: false, best: 1, rn: 1 }]);
    expect(await searchWorkspace(ctx("REPORTS_VIEW"), "laptop zzzz")).toMatchObject({ partial: true, widened: false, groups: [{ key: "stock" }] });
    queryRaw.mockReset();
    queryRaw.mockResolvedValue([]);
    expect(await searchWorkspace(ctx("REPORTS_VIEW"), "laptop zzzz today")).toMatchObject({ partial: false, widened: false, groups: [] });
    expect(queryRaw).toHaveBeenCalledTimes(4);
  });
  it("doesn't widen a search that is only a date", async () => {
    expect(await searchWorkspace(ctx("TRANSACTION_VIEW"), "today")).toMatchObject({ groups: [], widened: false });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });
  it("leaves out records without an amount when a limit is given", async () => {
    await searchWorkspace(ctx("ACCOUNTS_MANAGE"), "over 5000");
    expect(sent().text).toContain("FROM transactions t");
    expect(sent().text).not.toContain("FROM customers k");
  });
  it("doesn't ask the database when there is nothing to look for", async () => {
    expect((await searchWorkspace(ctx(...ALL_PERMISSIONS), "   ")).groups).toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();
  });
  it("puts the kind that was named first, then close names", async () => {
    const row = (cat: string, topic: boolean, best: number) => ({ cat, what: "", id: cat, title: cat, sub: "", day: null, amount: null, currency: null, status: null, path: "/", n: 1, total: null, topic, best, rn: 1 });
    queryRaw.mockResolvedValue([row("audit", false, 0), row("customers", false, 2), row("recurring", false, 2), row("sales", true, 0)]);
    expect((await searchWorkspace(ctx(...ALL_PERMISSIONS), "sales asha")).groups.map((g) => g.key)).toEqual(["sales", "customers", "recurring", "audit"]);
  });
});

describe("pages and help", () => {
  const who = (...p: PermissionKey[]) => ({ permissions: new Set<string>(p), employee: false });
  const ask = (q: string) => searchIntent(q, "2026-12-28", 4);
  it("offers reports by name to those who may open them", () => {
    expect(findPages(ask("trial balance"), who("REPORTS_VIEW"))[0]).toEqual({ path: "/reports/trial-balance", label: "Trial Balance" });
    expect(findPages(ask("trial balance"), who("TRANSACTION_VIEW"))).toEqual([]);
  });
  it("carries the dates along", () => {
    expect(findPages(ask("profit last month"), who("REPORTS_VIEW")).map((p) => p.path)).toContain("/reports/profit-and-loss?period=custom&from=2026-11-01&to=2026-11-30");
    expect(findPages(ask("sales today"), who("TRANSACTION_VIEW"))[0]).toEqual({ path: "/daybook?date=2026-12-28", label: "Day Book, 28 Dec 2026" });
  });
  it("offers help topics a person can use", () => {
    expect(findHelp(ask("cheques"), who("TRANSACTION_VIEW")).map((t) => t.id)).toContain("cheques");
    expect(findHelp(ask("cheques"), who())).toEqual([]);
  });
});

it("has a readable name for every status", () => {
  expect([statusText("PDC"), statusText("IN_HAND"), statusText("BOUNCED")]).toEqual(["Post-dated", "In hand", "Bounced"]);
  expect(new Set(CATEGORY_KEYS).size).toBe(CATEGORY_KEYS.length);
});
