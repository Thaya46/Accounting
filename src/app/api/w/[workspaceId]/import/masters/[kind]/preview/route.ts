import { apiWorkspace, json, parseBody, route } from "@/lib/api";
import { previewMasters } from "@/lib/import/masters";
import { masterBody, masterInput, masterKind } from "../body";

/** POST /api/w/[workspaceId]/import/masters/[ledgers|items]/preview — checks every row of the sheet; creates nothing. */
export const POST = route(async (req, { workspaceId, kind }) => {
  const k = masterKind(kind);
  const ctx = await apiWorkspace(workspaceId, ["DATA_IMPORT", "ACCOUNTS_MANAGE"]);
  return json(await previewMasters(ctx, k, masterInput(await parseBody(req, masterBody))));
});
