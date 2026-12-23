import { prisma } from "@/lib/db";
import type { ShipTo } from "./ship-to";

/** The places each customer's goods were delivered to before, the latest first, for the sales forms to offer again. */
export async function savedShipAddresses(workspaceId: string): Promise<(ShipTo & { partyId: string })[]> {
  const rows = await prisma.$queryRaw<{ partyId: string; name: string | null; gstin: string | null; address: string; state: string | null }[]>`
    SELECT "partyId", name, gstin, address, state FROM (
      SELECT "partyLedgerId" AS "partyId", "shipToName" AS name, "shipToGstin" AS gstin, "shipToAddress" AS address, "shipToState" AS state, date FROM transactions
      WHERE "workspaceId" = ${workspaceId} AND "shipToAddress" IS NOT NULL AND "partyLedgerId" IS NOT NULL
      UNION ALL
      SELECT "partyId", "shipToName", "shipToGstin", "shipToAddress", "shipToState", date FROM trade_documents
      WHERE "workspaceId" = ${workspaceId} AND "shipToAddress" IS NOT NULL
    ) s GROUP BY "partyId", name, gstin, address, state ORDER BY max(date) DESC LIMIT 500`;
  return rows.map((r) => ({ partyId: r.partyId, name: r.name ?? "", gstin: r.gstin ?? "", address: r.address, state: r.state ?? "" }));
}
