import { apiWorkspace, json, parseBody, route } from "@/lib/api";
import { importMasters } from "@/lib/import/masters";
import { masterBody, masterInput, masterKind } from "./body";

/** POST /api/w/[workspaceId]/import/masters/[ledgers|items] — creates the new ledgers or stock items in the sheet, with opening balances or stock. */
export const POST = route(async (req, { workspaceId, kind }) => {
  const k = masterKind(kind);
  const ctx = await apiWorkspace(workspaceId, ["DATA_IMPORT", "ACCOUNTS_MANAGE"]);
  return json(await importMasters(ctx, k, masterInput(await parseBody(req, masterBody))), 201);
});
