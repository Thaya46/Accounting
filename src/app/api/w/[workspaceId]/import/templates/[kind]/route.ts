import { apiWorkspace, route } from "@/lib/api";
import { prisma } from "@/lib/db";
import { notFound } from "@/lib/errors";
import { contentDisposition } from "@/lib/export/http";
import { templateWorkbook, TEMPLATE_KINDS, type TemplateKind } from "@/lib/import/templates";
import { XLSX_TYPE } from "@/lib/import/xlsx";

/** GET /api/w/[workspaceId]/import/templates/[kind] — an Excel template for ledgers, stock items or vouchers (DATA_IMPORT). */
export const GET = route(async (_req, { workspaceId, kind }) => {
  const ctx = await apiWorkspace(workspaceId, "DATA_IMPORT");
  if (!TEMPLATE_KINDS.includes(kind as TemplateKind)) throw notFound("No such template");
  const groups =
    kind === "ledgers"
      ? (await prisma.accountGroup.findMany({ where: { workspaceId: ctx.workspace.id }, select: { name: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] })).map((g) => g.name)
      : [];
  const file = templateWorkbook(kind as TemplateKind, { groups });
  return new Response(new Uint8Array(file.content), {
    headers: { "Content-Type": XLSX_TYPE, "Content-Disposition": contentDisposition(file.fileName), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
});
