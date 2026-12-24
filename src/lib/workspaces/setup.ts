/**
 * The setup checklist: what is worth doing before relying on the books. Nothing is ticked by hand, each step is
 * read from the data itself; people only say which steps they don't need.
 */
import { prisma } from "@/lib/db";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { DAILY_JOB_LATE_MS } from "@/lib/daily-job-state";
import { formatDate, isoDate } from "@/lib/dates";
import { badRequest, forbidden } from "@/lib/errors";

type Link = { href: string; label: string };
export type SetupStep = {
  id: SetupStepId;
  title: string;
  why: string;
  links: Link[];
  done: boolean;
  skipped: boolean;
  /** Something about a finished step that still needs attention. */
  warning?: string;
};
const IDS = ["details", "gst", "bank", "opening", "parties", "items", "entry", "team", "approvals", "backup", "employees"] as const;
export type SetupStepId = (typeof IDS)[number];

/** Ledgers every new workspace starts with, which say nothing about whether it was set up. */
const STARTING_PARTIES = ["AR", "AP"];

export async function setupChecklist(ctx: WorkspaceContext) {
  const workspaceId = ctx.workspace.id, at = (path: string) => `/w/${workspaceId}${path}`;
  const has = (p: Parameters<typeof ctx.permissions.has>[0]) => ctx.permissions.has(p);
  const [settings, profile, gst, bank, opening, parties, items, entries, members, invited, employees, platform] = await Promise.all([
    prisma.workspaceSettings.findUnique({ where: { workspaceId }, select: { setupSkipped: true, setupHidden: true, autoBackup: true, requireApproval: true, approvalThreshold: true } }),
    prisma.invoiceProfile.findUnique({ where: { workspaceId }, select: { address: true, stateCode: true } }),
    prisma.gstRegistration.count({ where: { workspaceId } }),
    prisma.account.count({ where: { workspaceId, isActive: true, subtype: "BANK", OR: [{ bankName: { not: null } }, { code: { not: "BANK-PRIMARY" } }, { name: { not: "Primary Bank Account" } }] } }),
    prisma.journalEntry.count({ where: { workspaceId, type: "OPENING" } }),
    prisma.account.count({ where: { workspaceId, isActive: true, subtype: { in: ["RECEIVABLE", "PAYABLE"] }, code: { notIn: STARTING_PARTIES } } }),
    prisma.stockItem.count({ where: { workspaceId } }),
    prisma.journalEntry.count({ where: { workspaceId, type: { not: "OPENING" } } }),
    prisma.workspaceMembership.count({ where: { workspaceId, status: "ACTIVE" } }),
    prisma.workspaceInvitation.count({ where: { workspaceId } }),
    prisma.employee.count({ where: { workspaceId } }),
    prisma.platformSettings.findFirst({ select: { dailyJobAt: true } }),
  ]);
  const skipped = new Set(settings?.setupSkipped ?? []);
  const jobLate = !platform?.dailyJobAt || Date.now() - platform.dailyJobAt.getTime() > DAILY_JOB_LATE_MS;
  const backsUp = Boolean(settings && settings.autoBackup !== "OFF");
  const step = (id: SetupStepId, title: string, why: string, done: boolean, links: (Link | false)[], more: Partial<SetupStep> = {}): SetupStep => ({ id, title, why, done, links: links.filter((l) => l !== false), skipped: !done && skipped.has(id), ...more });

  const steps: SetupStep[] = [
    step("details", "Fill in your invoice details", "Your address, state, logo, bank account and UPI print on every invoice.", Boolean(profile?.address && profile.stateCode), [{ href: at("/settings"), label: "Invoice details" }]),
    step("gst", "Add your GST registration", "With your GSTIN, invoices work out CGST, SGST or IGST, and your returns are prepared.", gst > 0, [{ href: at("/gst"), label: "Add a GSTIN" }]),
    step("bank", "Name your bank accounts", "Open Primary Bank Account to give it your bank's name, and add any others.", bank > 0, [has("ACCOUNTS_MANAGE") && { href: at("/accounts"), label: "Chart of Accounts" }]),
    step("opening", "Bring in your old balances", "From Tally in one go, from Excel, or ledger by ledger. Without them the balance sheet starts from zero.", opening > 0, [
      has("DATA_IMPORT") && has("ACCOUNTS_MANAGE") && { href: at("/import?tab=tally"), label: "From Tally" }, has("DATA_IMPORT") && has("ACCOUNTS_MANAGE") && { href: at("/import?tab=ledgers"), label: "From Excel" }, has("ACCOUNTS_MANAGE") && { href: at("/accounts"), label: "By hand" },
    ]),
    step("parties", "Add your customers and suppliers", "Each gets a ledger with the GSTIN, email and credit days that invoices and reminders use.", parties > 0, [has("ACCOUNTS_MANAGE") && { href: at("/accounts"), label: "Chart of Accounts" }]),
    step("items", "Add your stock items", "For goods you keep by quantity. Invoices and bills then move the stock.", items > 0, [{ href: at("/inventory/items"), label: "Stock items" }]),
    step("entry", "Post your first entry", "An invoice, a bill or a payment, to see how it all fits together.", entries > 0, [has("TRANSACTION_CREATE") && { href: at("/billing"), label: "Invoice or bill" }, has("TRANSACTION_CREATE") && { href: at("/transactions/new"), label: "Payment or receipt" }]),
    step("team", "Invite your team", "Each person signs in as themselves, and sees and does only what their role allows.", members > 1 || invited > 0, [has("USERS_MANAGE") && { href: at("/users"), label: "Users & Roles" }]),
    step("approvals", "Decide who approves entries", "Have everything approved, or only entries above an amount.", Boolean(settings?.requireApproval || settings?.approvalThreshold), [{ href: at("/settings"), label: "Accounting & workflow" }]),
    step("backup", "Turn on automatic backups", "A full copy every day or week, kept without anyone having to remember.", backsUp, [has("DATA_BACKUP") && { href: at("/settings"), label: "Backup" }], {
      warning: jobLate && backsUp ? `Automatic backups are on, but the site's daily job ${platform?.dailyJobAt ? `last ran on ${formatDate(isoDate(platform.dailyJobAt))}` : "has never run"}, so none are being made. Ask the platform's Super Admin to look into it.` : undefined,
    }),
    step("employees", "Add your employees", "For salaries, payslips, leave and expense claims.", employees > 0, [has("PAYROLL_MANAGE") && { href: at("/payroll/employees"), label: "Employees" }]),
  ];
  const wanted = steps.filter((s) => !s.skipped);
  return { steps, total: wanted.length, done: wanted.filter((s) => s.done).length, next: wanted.filter((s) => !s.done), hidden: settings?.setupHidden ?? false };
}
export type SetupChecklist = Awaited<ReturnType<typeof setupChecklist>>;

const mayChange = (ctx: WorkspaceContext) => {
  if (!ctx.permissions.has("SETTINGS_MANAGE")) throw forbidden("Only people who manage the settings can change the checklist.");
};

export async function skipSetupStep(ctx: WorkspaceContext, id: string, skip: boolean) {
  mayChange(ctx);
  if (!IDS.includes(id as SetupStepId)) throw badRequest("That step isn't on the list.");
  const workspaceId = ctx.workspace.id;
  // In one statement, so two people ticking different steps at once can't undo each other.
  if (skip) await prisma.$executeRaw`UPDATE workspace_settings SET "setupSkipped" = array_append(array_remove("setupSkipped", ${id}), ${id}) WHERE "workspaceId" = ${workspaceId}`;
  else await prisma.$executeRaw`UPDATE workspace_settings SET "setupSkipped" = array_remove("setupSkipped", ${id}) WHERE "workspaceId" = ${workspaceId}`;
}

export async function hideSetup(ctx: WorkspaceContext, hidden: boolean) {
  mayChange(ctx);
  await prisma.workspaceSettings.updateMany({ where: { workspaceId: ctx.workspace.id }, data: { setupHidden: hidden } });
}
