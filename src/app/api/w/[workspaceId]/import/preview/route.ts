import { z } from "zod";
import { ApiError, apiWorkspace, json, parseBody, route } from "@/lib/api";
import { MAX_IMPORT_BYTES } from "@/lib/import/analyze";
import { previewImport, previewSpreadsheetImport } from "@/lib/import/service";
import { decodeUpload, MAX_SPREADSHEET_BYTES, SpreadsheetError } from "@/lib/import/table";

const bodySchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    content: z.string().max(MAX_IMPORT_BYTES, "The file is larger than 5 MB.").optional(),
    /** A spreadsheet (.xlsx or .csv of vouchers), base64. */
    file: z.string().max(Math.ceil(MAX_SPREADSHEET_BYTES / 3) * 4 + 8, "The file is larger than 3 MB. Split it into smaller files.").optional(),
  })
  .refine((b) => Boolean(b.content) !== Boolean(b.file), "Send the file's text or its bytes.");

/**
 * POST /api/w/[workspaceId]/import/preview — `{ fileName, content }` (JSON or Tally XML text, ≤ 5 MB)
 * or `{ fileName, file }` (an .xlsx or .csv voucher sheet as base64, ≤ 3 MB).
 * Validates the file, checks workspace, accounts, categories and duplicates,
 * and stores an ImportJob in PREVIEW status (DATA_IMPORT).
 */
export const POST = route(async (req, { workspaceId }) => {
  const ctx = await apiWorkspace(workspaceId, "DATA_IMPORT");
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_IMPORT_BYTES * 2 + 4096) throw new ApiError(413, "The file is larger than 5 MB.", "PAYLOAD_TOO_LARGE");
  const body = await parseBody(req, bodySchema);
  if (body.file) {
    let bytes: Uint8Array;
    try {
      bytes = decodeUpload(body.file);
    } catch (e) {
      if (e instanceof SpreadsheetError) throw new ApiError(400, e.message, "BAD_REQUEST");
      throw e;
    }
    return json(await previewSpreadsheetImport(ctx, { fileName: body.fileName, bytes }), 201);
  }
  return json(await previewImport(ctx, { fileName: body.fileName, content: body.content }), 201);
});
