/**
 * A small .xlsx reader and writer, so BIZACC needs no spreadsheet package.
 *
 * Reading gives the cell values of each sheet in a workbook saved by Excel, LibreOffice
 * or Google Sheets, as text. Date-formatted cells come back as YYYY-MM-DD. Formulas are
 * not evaluated: a formula cell gives the value the program last saved for it.
 * Writing makes simple workbooks (a bold header row, column widths, text columns) for
 * import templates and report downloads.
 *
 * Server-only: uses node:zlib.
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";

export class SpreadsheetError extends Error {}

export type Sheet = { name: string; hidden: boolean; rows: string[][] };

const MAX_PART_BYTES = 60 * 1024 * 1024;
const MAX_ROWS = 50_000;
const MAX_COLUMNS = 200;

export const isZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
/** The old binary .xls format (and password-protected .xlsx files, which use the same wrapper). */
export const isOleFile = (b: Uint8Array) => b.length > 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;

// ───────────────────────────── zip ─────────────────────────────

type ZipEntry = { method: number; flags: number; compressedSize: number; size: number; offset: number };

function zipEntries(buf: Buffer): Map<string, ZipEntry> {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new SpreadsheetError("This file is damaged or isn't an Excel workbook.");
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const entries = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new SpreadsheetError("This file is damaged or isn't an Excel workbook.");
    const nameLength = buf.readUInt16LE(p + 28);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLength).replace(/\\/g, "/").replace(/^\/+/, "");
    entries.set(name.toLowerCase(), {
      flags: buf.readUInt16LE(p + 8),
      method: buf.readUInt16LE(p + 10),
      compressedSize: buf.readUInt32LE(p + 20),
      size: buf.readUInt32LE(p + 24),
      offset: buf.readUInt32LE(p + 42),
    });
    p += 46 + nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return entries;
}

function readPart(buf: Buffer, entries: Map<string, ZipEntry>, path: string): string | null {
  const e = entries.get(path.toLowerCase());
  if (!e) return null;
  if (e.flags & 1) throw new SpreadsheetError("This workbook is password protected. Remove the password in Excel and upload it again.");
  if (e.size > MAX_PART_BYTES) throw new SpreadsheetError("This workbook is too large to read. Split it into smaller files.");
  if (e.offset + 30 > buf.length || buf.readUInt32LE(e.offset) !== 0x04034b50) throw new SpreadsheetError("This file is damaged or isn't an Excel workbook.");
  const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
  const data = buf.subarray(start, start + e.compressedSize);
  let out: Buffer;
  if (e.method === 0) out = data;
  else if (e.method === 8) {
    try {
      out = inflateRawSync(data, { maxOutputLength: MAX_PART_BYTES });
    } catch {
      throw new SpreadsheetError("This file is damaged or too large to read.");
    }
  } else throw new SpreadsheetError("This workbook uses a compression BIZACC can't read. Open it in Excel and save it again as .xlsx.");
  return out.toString("utf8");
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(files: { name: string; content: string }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const raw = Buffer.from(f.content, "utf8");
    const packed = deflateRawSync(raw);
    const name = Buffer.from(f.name, "utf8");
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12); // 1 Jan 1980
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

// ───────────────────────────── XML helpers ─────────────────────────────

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function unescapeXml(s: string) {
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
      if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/_x([0-9a-f]{4})_/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return m ? unescapeXml(m[1] ?? m[2]) : null;
}

/** Drops namespace prefixes from element names (some writers use <x:row>). */
const plainTags = (xml: string) => xml.replace(/<(\/?)[A-Za-z][\w.-]*:(?=[A-Za-z])/g, "<$1");

/** The text of a shared or inline string: every <t>, without phonetic runs. */
function richText(xml: string) {
  let out = "";
  for (const m of xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) out += m[1] ?? "";
  return unescapeXml(out);
}

// ───────────────────────────── reading ─────────────────────────────

const BUILT_IN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function dateStyles(stylesXml: string | null): Set<number> {
  const out = new Set<number>();
  if (!stylesXml) return out;
  const xml = plainTags(stylesXml);
  const custom = new Map<number, string>();
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = Number(attr(m[0], "numFmtId"));
    custom.set(id, attr(m[0], "formatCode") ?? "");
  }
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? "";
  let i = 0;
  for (const m of xfs.matchAll(/<xf\b[^>]*>/g)) {
    const id = Number(attr(m[0], "numFmtId") ?? 0);
    const code = custom.get(id);
    // A custom format is a date when it has day or year parts outside quoted text and [..] blocks.
    const isDate = code !== undefined ? /[dy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "")) : BUILT_IN_DATE_FORMATS.has(id);
    if (isDate) out.add(i);
    i++;
  }
  return out;
}

function serialToIso(serial: number, date1904: boolean) {
  const days = Math.floor(serial);
  // 1900 system: day 1 is 1 Jan 1900 and Excel counts a 29 Feb 1900 that never was.
  const base = date1904 ? Date.UTC(1904, 0, 1) : days < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  const d = new Date(base + days * 86_400_000);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

/** Numbers as plain text, without float noise like 1234.5600000000002. */
function cleanNumber(v: string) {
  const n = Number(v);
  if (!Number.isFinite(n)) return v.trim();
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return n.toFixed(0);
  return String(Number(n.toFixed(6)));
}

function columnIndex(ref: string) {
  let n = 0;
  for (const ch of ref.toUpperCase()) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

function sheetRows(rawXml: string, shared: string[], dates: Set<number>, date1904: boolean): string[][] {
  const xml = plainTags(rawXml);
  const data = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml)?.[1] ?? "";
  const rows: string[][] = [];
  let nextRow = 0;
  for (const m of data.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(attr(m[1], "r"));
    const index = Number.isInteger(r) && r > 0 ? r - 1 : nextRow;
    nextRow = index + 1;
    if (index >= MAX_ROWS) throw new SpreadsheetError(`A sheet can have at most ${MAX_ROWS.toLocaleString("en-IN")} rows. Split the file.`);
    const cells: string[] = [];
    let col = 0;
    for (const c of (m[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(c[1], "r");
      if (ref) col = columnIndex(ref);
      if (col < 0 || col >= MAX_COLUMNS) {
        col++;
        continue;
      }
      const type = attr(c[1], "t");
      const style = Number(attr(c[1], "s") ?? -1);
      const body = c[2] ?? "";
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value = "";
      if (type === "s") value = shared[Number(v)] ?? "";
      else if (type === "inlineStr") value = richText(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? "");
      else if (type === "str") value = unescapeXml(v ?? "");
      else if (type === "b") value = v === "1" ? "TRUE" : v === "0" ? "FALSE" : "";
      else if (type === "d") value = unescapeXml(v ?? "").slice(0, 10);
      else if (type === "e") value = "";
      else if (v !== undefined && v.trim() !== "") value = dates.has(style) && Number.isFinite(Number(v)) ? serialToIso(Number(v), date1904) : cleanNumber(unescapeXml(v));
      cells[col] = value.replace(/\u00a0/g, " ").trim();
      col++;
    }
    rows[index] = Array.from(cells, (x) => x ?? "");
  }
  const out = Array.from(rows, (x) => x ?? []);
  while (out.length && out[out.length - 1].every((x) => !x)) out.pop();
  return out;
}

/** Resolves a relationship target against the folder of the part that points to it. */
function resolvePath(folder: string, target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = `${folder}/${target}`.split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p && p !== ".") out.push(p);
  }
  return out.join("/");
}

/** Reads every sheet of an .xlsx workbook. */
export function readWorkbook(bytes: Uint8Array): Sheet[] {
  if (isOleFile(bytes)) throw new SpreadsheetError("This is an old .xls file or a password-protected workbook. Open it in Excel and save it as .xlsx (Excel Workbook), then upload that.");
  if (!isZip(bytes)) throw new SpreadsheetError("This isn't an Excel workbook (.xlsx).");
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = zipEntries(buf);
  let wbPath = "xl/workbook.xml";
  for (const m of plainTags(readPart(buf, entries, "_rels/.rels") ?? "").matchAll(/<Relationship\b[^>]*>/g)) {
    const target = attr(m[0], "Target");
    if ((attr(m[0], "Type") ?? "").endsWith("/officeDocument") && target) wbPath = resolvePath("", target);
  }
  const workbook = readPart(buf, entries, wbPath);
  if (!workbook) throw new SpreadsheetError("This file is damaged or isn't an Excel workbook.");
  const folder = wbPath.split("/").slice(0, -1).join("/");
  const relsXml = readPart(buf, entries, `${folder}/_rels/${wbPath.split("/").pop()}.rels`) ?? "";
  const rels = new Map<string, { type: string; target: string }>();
  for (const m of plainTags(relsXml).matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    if (id) rels.set(id, { type: attr(m[0], "Type") ?? "", target: attr(m[0], "Target") ?? "" });
  }
  const relOf = (kind: string) => [...rels.values()].find((r) => r.type.endsWith(`/${kind}`));
  const sharedRel = relOf("sharedStrings");
  const stylesRel = relOf("styles");
  const sharedXml = readPart(buf, entries, sharedRel ? resolvePath(folder, sharedRel.target) : `${folder}/sharedStrings.xml`);
  const shared = sharedXml ? [...plainTags(sharedXml).matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => richText(m[1] ?? "")) : [];
  const dates = dateStyles(readPart(buf, entries, stylesRel ? resolvePath(folder, stylesRel.target) : `${folder}/styles.xml`));
  const wb = plainTags(workbook);
  const date1904 = /<workbookPr\b[^>]*\sdate1904\s*=\s*["'](1|true)["']/i.test(wb);

  const sheets: Sheet[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const tag = m[0];
    const relId = /\s(?:[\w]+:)?id\s*=\s*"([^"]*)"/.exec(tag)?.[1];
    const rel = relId ? rels.get(relId) : undefined;
    if (!rel || !rel.type.endsWith("/worksheet")) continue;
    const xml = readPart(buf, entries, resolvePath(folder, rel.target));
    if (xml === null) continue;
    sheets.push({ name: attr(tag, "name") ?? `Sheet${sheets.length + 1}`, hidden: /hidden/i.test(attr(tag, "state") ?? ""), rows: sheetRows(xml, shared, dates, date1904) });
  }
  if (!sheets.length) throw new SpreadsheetError("This workbook has no sheets BIZACC can read.");
  return sheets;
}

// ───────────────────────────── writing ─────────────────────────────

export type Cell = string | number | null | undefined;
export type WriteSheet = {
  name: string;
  rows: Cell[][];
  /** Column widths in characters. */
  widths?: number[];
  /** Columns (0-based) formatted as text, so Excel keeps leading zeros in codes, GSTINs and phone numbers. */
  textColumns?: number[];
  /** Bold, shaded first row that stays in view while scrolling. Default true. */
  header?: boolean;
};

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const escapeXml = (s: string) =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function columnName(i: number) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function sheetXml(sheet: WriteSheet) {
  const header = sheet.header !== false;
  const text = new Set(sheet.textColumns ?? []);
  const width = Math.max(sheet.widths?.length ?? 0, ...sheet.rows.map((r) => r.length), 1);
  const cols = Array.from({ length: width }, (_, i) => {
    const w = sheet.widths?.[i] ?? 14;
    return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"${text.has(i) ? ` style="2"` : ""}/>`;
  }).join("");
  const rows = sheet.rows
    .map((row, r) => {
      const cells = row
        .map((value, c) => {
          if (value === null || value === undefined || value === "") return "";
          const ref = `${columnName(c)}${r + 1}`;
          const style = header && r === 0 ? 1 : text.has(c) ? 2 : 0;
          const s = style ? ` s="${style}"` : "";
          if (typeof value === "number" && Number.isFinite(value) && !text.has(c)) return `<c r="${ref}"${s}><v>${value}</v></c>`;
          return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
        })
        .join("");
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join("");
  const pane = header ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${pane}<cols>${cols}</cols><sheetData>${rows}</sheetData></worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE6ECF5"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** Sheet names: at most 31 characters, none of : \ / ? * [ ], and unique. */
function sheetNames(sheets: WriteSheet[]) {
  const used = new Set<string>();
  return sheets.map((s, i) => {
    const base = s.name.replace(/[:\\/?*[\]]/g, " ").trim().slice(0, 31) || `Sheet${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 28)} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** Writes an .xlsx workbook. */
export function writeWorkbook(sheets: WriteSheet[]): Buffer {
  const names = sheetNames(sheets);
  const overrides = sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("");
  return zip([
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${overrides}</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: "xl/styles.xml", content: STYLES },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, content: sheetXml(s) })),
  ]);
}
