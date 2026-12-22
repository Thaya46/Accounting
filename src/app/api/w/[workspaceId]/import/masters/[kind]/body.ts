import { z } from "zod";
import { ApiError } from "@/lib/api";
import { notFound } from "@/lib/errors";
import { MASTER_KINDS, type MasterKind } from "@/lib/import/masters";
import { decodeUpload, MAX_SPREADSHEET_BYTES, SpreadsheetError } from "@/lib/import/table";

export const masterBody = z.object({
  fileName: z.string().trim().min(1).max(255),
  /** The .xlsx or .csv file, base64. */
  file: z.string().min(1).max(Math.ceil(MAX_SPREADSHEET_BYTES / 3) * 4 + 8, "The file is larger than 3 MB. Split it into smaller files."),
  openingDate: z.string().max(10).default(""),
});

export function masterKind(kind: string): MasterKind {
  if (!MASTER_KINDS.includes(kind as MasterKind)) throw notFound("Not found");
  return kind as MasterKind;
}

export function masterInput(body: z.infer<typeof masterBody>) {
  try {
    return { fileName: body.fileName, bytes: decodeUpload(body.file), openingDate: body.openingDate };
  } catch (e) {
    if (e instanceof SpreadsheetError) throw new ApiError(400, e.message, "BAD_REQUEST");
    throw e;
  }
}
