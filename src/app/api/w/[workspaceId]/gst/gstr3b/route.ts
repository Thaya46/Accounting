import { returnInputFrom } from "@/app/w/[workspaceId]/gst/payment/input";
import { MONTH_RE, periodLabel, QUARTER_RE } from "@/lib/accounting/gst-setoff";
import { gstr3bFile, gstr3bJson, portalPeriod } from "@/lib/accounting/gstr3b-file";
import { apiWorkspace, badRequest, route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";

/**
 * GSTR-3B as a file for the portal's offline upload. Takes the same parameters as the page Pay GST and file
 * GSTR-3B, so it holds the figures shown there. tables=own leaves out what the portal fills from GSTR-1.
 */
export const GET = route(async (req, { workspaceId }) => {
  const ctx = await apiWorkspace(workspaceId, "DATA_EXPORT");
  const sp = Object.fromEntries(req.nextUrl.searchParams);
  if (!sp.registration) throw badRequest("Choose one of your GST registrations.");
  if (!MONTH_RE.test(sp.period ?? "") && !QUARTER_RE.test(sp.period ?? "")) throw badRequest("Choose the month or quarter of the return.");
  const own = sp.tables === "own";
  const { figures } = await gstr3bFile(ctx, returnInputFrom(sp, sp.registration, sp.period, todayInTimeZone(ctx.workspace.timeZone)));
  await audit(prisma, { workspaceId, actor: ctx.actor, entityType: "GST_RETURN", entityId: sp.registration, action: "GSTR3B_FILE_MADE", after: { gstin: figures.gstin, period: periodLabel(sp.period), tables: own ? "not filled from GSTR-1" : "all" } });
  return new Response(JSON.stringify(gstr3bJson(figures, { own })), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="GSTR3B-${figures.gstin}-${portalPeriod(sp.period)}.json"`,
      "cache-control": "private, no-store",
    },
  });
});
