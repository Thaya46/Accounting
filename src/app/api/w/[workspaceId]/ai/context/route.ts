import { apiWorkspace, json, route } from "@/lib/api";
import { buildParseContext } from "@/lib/transactions/ai-context";

/**
 * GET — what the in-app assistant needs to understand answers for this
 * workspace: its active categories and accounts (payment, ledger and loan
 * accounts — the assistant picks the ones that fit each question), known
 * contacts, the workspace's "today" and currency, and whether posting needs
 * approval. Always fresh, so newly added accounts appear immediately.
 */
export const GET = route(async (_req, { workspaceId }) => {
  const ctx = await apiWorkspace(workspaceId, "TRANSACTION_CREATE");
  const pc = await buildParseContext(ctx);
  const s = ctx.workspace.settings;
  const limits = [s?.approvalThreshold, s?.secondApprovalThreshold].filter((v) => v != null);
  return json(
    {
      today: pc.today,
      currency: pc.currency,
      workspaceName: ctx.workspace.name,
      accounts: pc.accounts,
      categories: pc.categories,
      customers: pc.customers ?? [],
      vendors: pc.vendors ?? [],
      canPost: ctx.permissions.has("TRANSACTION_POST"),
      approval: { required: Boolean(s?.requireApproval), threshold: limits.length ? limits.reduce((a, b) => (a.lte(b) ? a : b)).toString() : null },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
});
