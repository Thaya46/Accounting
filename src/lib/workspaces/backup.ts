/**
 * Workspace backup and restore, like Tally's Backup and Restore.
 *
 * A backup is every record of one workspace (accounts, vouchers, stock, payroll,
 * GST returns, attachments, users' roles and the audit trail), read table by table
 * from the Prisma schema, so tables added later are included without changes here.
 * The file is gzip-compressed JSON, signed with this installation's key: only
 * backups made by this BIZACC can be restored, so a hand-made file can't inject
 * records that point into other workspaces.
 *
 * A restore always creates a new workspace. Every record gets a new ID, and every
 * reference to an old ID (in any text, list or JSON field) is changed to the new one,
 * so a copy can sit next to the original. People are matched by email; records made
 * by someone who isn't on this platform are attributed to whoever restores.
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { Prisma } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { env } from "@/lib/env";

export const BACKUP_FORMAT = "bizacc-backup";
export const BACKUP_VERSION = 1;
const MAGIC = "BIZACC-BACKUP 1\n";

type Model = (typeof Prisma.dmmf.datamodel.models)[number];
type Field = Model["fields"][number];
type Row = Record<string, unknown>;

const MODELS = Prisma.dmmf.datamodel.models;
const MODEL = new Map(MODELS.map((m) => [m.name, m]));

/** Records outside any workspace that workspace records point to; matched on restore, never copied. */
const GLOBAL = new Set(["User", "Permission"]);
/**
 * Workspace records a backup leaves out: support visits (tied to sign-in sessions), invitations
 * (their links are single-use), email logs, failures on the site itself, and the backup files.
 */
const SKIP = new Set(["Workspace", "SupportVisit", "WorkspaceInvitation", "NotificationLog", "BackupFile", "AppProblem"]);

const scalars = (m: Model) => m.fields.filter((f) => f.kind === "scalar" || f.kind === "enum");
const relations = (m: Model) => m.fields.filter((f) => f.kind === "object" && f.relationFromFields?.length);
const hasWorkspace = (m: Model) => m.fields.some((f) => f.name === "workspaceId" && f.kind === "scalar");

/** The tables a backup holds, in an order that lets each one be inserted after the ones it points to. */
export const BACKUP_TABLES: { model: string; parent: { relation: string } | null }[] = (() => {
  const included = new Map<string, { relation: string } | null>();
  for (const m of MODELS) if (!SKIP.has(m.name) && !GLOBAL.has(m.name) && hasWorkspace(m)) included.set(m.name, null);
  // Child tables without a workspace column (role permissions, attachments, pay run lines...): filtered through their parent.
  for (const m of MODELS) {
    if (included.has(m.name) || SKIP.has(m.name) || GLOBAL.has(m.name)) continue;
    const rels = relations(m);
    const parent = rels.find((r) => included.has(r.type) && hasWorkspace(MODEL.get(r.type)!));
    if (parent && rels.every((r) => included.has(r.type) || GLOBAL.has(r.type))) included.set(m.name, { relation: parent.name });
  }
  // Topological order on relations between included tables; WorkspaceSettings first (the period lock reads it).
  const order: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (name: string, path: string[]) => {
    if (state.get(name) === "done") return;
    if (state.get(name) === "visiting") throw Error(`Backup tables refer to each other in a loop: ${[...path, name].join(" → ")}`);
    state.set(name, "visiting");
    for (const r of relations(MODEL.get(name)!)) if (r.type !== name && included.has(r.type)) visit(r.type, [...path, name]);
    state.set(name, "done");
    order.push(name);
  };
  visit("WorkspaceSettings", []);
  for (const name of included.keys()) visit(name, []);
  return order.map((model) => ({ model, parent: included.get(model)! }));
})();

const lowerFirst = (s: string) => s[0].toLowerCase() + s.slice(1);
type Delegate = { findMany(args: unknown): Promise<Row[]>; createMany(args: unknown): Promise<unknown> };
const delegate = (db: Tx, model: string) => (db as unknown as Record<string, Delegate>)[lowerFirst(model)];

// ───────────────────────────── Encoding values ─────────────────────────────

function encodeValue(f: Field, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (f.isList && Array.isArray(v)) return v.map((x) => encodeValue({ ...f, isList: false }, x));
  switch (f.type) {
    case "DateTime": return (v as Date).toISOString();
    case "Decimal": case "BigInt": return String(v);
    case "Bytes": return Buffer.from(v as Uint8Array).toString("base64");
    default: return v;
  }
}

function decodeValue(f: Field, v: unknown): unknown {
  if (v === null || v === undefined) return f.type === "Json" && !f.isRequired ? Prisma.DbNull : null;
  if (f.isList && Array.isArray(v)) return v.map((x) => decodeValue({ ...f, isList: false }, x));
  switch (f.type) {
    case "DateTime": return new Date(v as string);
    case "Decimal": return String(v);
    case "BigInt": return BigInt(v as string);
    case "Bytes": return Buffer.from(v as string, "base64");
    default: return v;
  }
}

// ───────────────────────────── The file ─────────────────────────────

export type BackupTable = { fields: string[]; rows: unknown[][] };
export type BackupBody = {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: string;
  createdBy: { name: string; email: string | null };
  source: { workspaceId: string; code: string; name: string; companyName: string };
  workspace: Row;
  /** People the records refer to, so a restore can match them by email. */
  users: { id: string; email: string; name: string }[];
  permissions: { id: string; key: string }[];
  tables: Record<string, BackupTable>;
};

const signingKey = () => createHmac("sha256", Buffer.from(env.encryptionKey, "base64")).update("bizacc workspace backup v1").digest();
const sign = (data: Buffer) => createHmac("sha256", signingKey()).update(data).digest();

/** ID-like text: Prisma's cuid() (25 characters from "c") and UUIDs, as the app makes them. */
const ID_TOKEN = /(?<![a-z0-9])c[a-z0-9]{24}(?![a-z0-9])|(?<![0-9a-f-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f-])/g;

function eachString(v: unknown, fn: (s: string) => void) {
  if (typeof v === "string") fn(v);
  else if (Array.isArray(v)) for (const x of v) eachString(x, fn);
  else if (v && typeof v === "object") for (const x of Object.values(v)) eachString(x, fn);
}

/** Reads every record of a workspace into a backup body. */
export async function collectBackup(db: Tx, workspaceId: string, by: { name: string; email: string | null }): Promise<BackupBody> {
  const ws = await db.workspace.findUnique({ where: { id: workspaceId } });
  if (!ws) throw Error("Workspace not found");
  const tables: Record<string, BackupTable> = {};
  const ownIds = new Set<string>([ws.id]);
  for (const { model, parent } of BACKUP_TABLES) {
    const m = MODEL.get(model)!;
    const fields = scalars(m);
    const where = parent ? { [parent.relation]: { workspaceId } } : { workspaceId };
    const rows = await delegate(db, model).findMany({ where });
    const pk = fields.find((f) => f.isId);
    if (pk) for (const r of rows) ownIds.add(String(r[pk.name]));
    tables[model] = { fields: fields.map((f) => f.name), rows: rows.map((r) => fields.map((f) => encodeValue(f, r[f.name]))) };
  }
  // People and permissions the records point to (by relation, or by an ID inside any text).
  const outside = new Set<string>();
  for (const t of Object.values(tables)) for (const row of t.rows) eachString(row, (s) => { for (const id of s.match(ID_TOKEN) ?? []) if (!ownIds.has(id)) outside.add(id); });
  const ids = [...outside];
  const users: BackupBody["users"] = [];
  for (let i = 0; i < ids.length; i += 1000) users.push(...(await db.user.findMany({ where: { id: { in: ids.slice(i, i + 1000) } }, select: { id: true, email: true, name: true } })));
  const permissions = await db.permission.findMany({ select: { id: true, key: true } });
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    createdBy: by,
    source: { workspaceId: ws.id, code: ws.code, name: ws.name, companyName: ws.companyName },
    workspace: Object.fromEntries(scalars(MODEL.get("Workspace")!).map((f) => [f.name, encodeValue(f, (ws as Row)[f.name])])),
    users,
    permissions,
    tables,
  };
}

/** The backup file: a one-line header, the signature, then the compressed body. */
export function packBackup(body: BackupBody): Buffer {
  const data = gzipSync(Buffer.from(JSON.stringify(body)), { level: 6 });
  return Buffer.concat([Buffer.from(MAGIC), Buffer.from(sign(data).toString("hex") + "\n"), data]);
}

export class BackupFileError extends Error {}

/** Checks a backup file's signature and reads it. Throws BackupFileError with a readable message. */
export function unpackBackup(file: Buffer): BackupBody {
  const head = Buffer.from(MAGIC);
  if (file.length < head.length + 65 || !file.subarray(0, head.length).equals(head)) throw new BackupFileError("This isn't a BIZACC backup file.");
  const sig = Buffer.from(file.subarray(head.length, head.length + 64).toString(), "hex");
  const data = file.subarray(head.length + 65);
  const expected = sign(data);
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) {
    throw new BackupFileError("This backup wasn't made by this BIZACC, or it was changed after it was made, so it can't be restored.");
  }
  let body: BackupBody;
  try {
    body = JSON.parse(gunzipSync(data).toString("utf8")) as BackupBody;
  } catch {
    throw new BackupFileError("The backup file is damaged.");
  }
  if (body.format !== BACKUP_FORMAT) throw new BackupFileError("This isn't a BIZACC backup file.");
  if (body.version > BACKUP_VERSION) throw new BackupFileError("This backup was made by a newer version of BIZACC.");
  return body;
}

// ───────────────────────────── Summary ─────────────────────────────

/** Emails are stored in lower case; a backup's are matched both as written and lowered. */
const emailsOf = (body: BackupBody) => [...new Set(body.users.flatMap((u) => [u.email, u.email.toLowerCase()]))];

const COUNTED: [string, string][] = [
  ["Transaction", "vouchers"], ["Account", "ledgers"], ["StockItem", "stock items"], ["Employee", "employees"],
  ["TransactionDocument", "attachments"], ["GstReturn", "GST returns"], ["AuditEvent", "audit entries"], ["WorkspaceMembership", "members"],
];

export type BackupSummary = {
  source: BackupBody["source"]; createdAt: string; createdBy: BackupBody["createdBy"];
  counts: { label: string; count: number }[]; records: number;
  people: { email: string; name: string; found: boolean }[];
};

export async function summarise(db: Tx, body: BackupBody): Promise<BackupSummary> {
  const found = await db.user.findMany({ where: { email: { in: emailsOf(body) } }, select: { email: true } });
  const have = new Set(found.map((u) => u.email.toLowerCase()));
  return {
    source: body.source, createdAt: body.createdAt, createdBy: body.createdBy,
    counts: COUNTED.map(([model, label]) => ({ label, count: body.tables[model]?.rows.length ?? 0 })),
    records: Object.values(body.tables).reduce((s, t) => s + t.rows.length, 0),
    people: body.users.map((u) => ({ email: u.email, name: u.name, found: have.has(u.email.toLowerCase()) })).sort((a, b) => a.email.localeCompare(b.email)),
  };
}

// ───────────────────────────── Restore ─────────────────────────────

/** A new ID shaped like the old one (UUID or cuid), so anything that checks the shape still accepts it. */
function newIdLike(old: string) {
  if (/^[0-9a-f]{8}-/.test(old)) return randomUUID();
  const t = Date.now().toString(36);
  return ("c" + t + randomBytes(16).toString("hex").replace(/[^a-z0-9]/g, "")).slice(0, 25).padEnd(25, "0");
}

export type RestoreResult = { workspaceId: string; records: number; unmatched: string[] };

/**
 * Restores a backup as a new workspace, in one database transaction: all of it, or nothing.
 * `actorId` gets the records of people who aren't on this platform.
 */
export async function restoreBackup(db: Tx, body: BackupBody, target: { name: string; code: string; actorId: string }): Promise<RestoreResult> {
  const map = new Map<string, string>();
  const newWs = newIdLike(body.source.workspaceId);
  map.set(body.source.workspaceId, newWs);

  // People, by email. Super Admins can't be workspace members, so their memberships are dropped.
  const people = await db.user.findMany({ where: { email: { in: emailsOf(body) } }, select: { id: true, email: true, platformRole: true } });
  const byEmail = new Map(people.map((p) => [p.email.toLowerCase(), p]));
  const unmatched: string[] = [];
  const members = new Set<string>();
  for (const u of body.users) {
    const p = byEmail.get(u.email.toLowerCase());
    if (!p) unmatched.push(u.email);
    map.set(u.id, p?.id ?? target.actorId);
    if (p && p.platformRole !== "SUPER_ADMIN") members.add(p.id);
  }
  // Permissions, by key.
  const perms = await db.permission.findMany({ select: { id: true, key: true } });
  const permByKey = new Map(perms.map((p) => [p.key, p.id]));
  const knownPerms = new Set(perms.map((p) => p.id));
  for (const p of body.permissions) {
    const id = permByKey.get(p.key);
    if (id) map.set(p.id, id);
  }

  // New IDs for every record whose key is its own (not a reference to another record).
  const tables = BACKUP_TABLES.filter((t) => body.tables[t.model]);
  for (const { model } of tables) {
    const m = MODEL.get(model)!;
    const pk = m.fields.find((f) => f.isId);
    if (!pk || relations(m).some((r) => r.relationFromFields!.includes(pk.name))) continue;
    const t = body.tables[model];
    const at = t.fields.indexOf(pk.name);
    for (const row of t.rows) {
      const old = String(row[at]);
      if (!map.has(old)) map.set(old, newIdLike(old));
    }
  }
  const exact = new Set([...map.keys()].filter((k) => !k.match(ID_TOKEN)));
  const remapText = (s: string) => (exact.has(s) ? map.get(s)! : s.replace(ID_TOKEN, (id) => map.get(id) ?? id));
  const remap = (v: unknown): unknown => {
    if (typeof v === "string") return remapText(v);
    if (Array.isArray(v)) return v.map(remap);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [remapText(k), remap(x)]));
    return v;
  };

  // Decode and re-key every row.
  const restored = new Map<string, Row[]>();
  for (const { model } of tables) {
    const m = MODEL.get(model)!;
    const t = body.tables[model];
    const fields = new Map(scalars(m).map((f) => [f.name, f]));
    const fkFields = new Set(relations(m).flatMap((r) => r.relationFromFields!));
    const pk = m.fields.find((f) => f.isId);
    const rows: Row[] = [];
    for (const raw of t.rows) {
      const row: Row = {};
      t.fields.forEach((name, i) => {
        const f = fields.get(name);
        // Columns the schema no longer has are dropped; new ones take their defaults.
        if (!f || isAutoIncrement(f)) return;
        const value = f.type === "String" || f.type === "Json" ? remap(raw[i]) : raw[i];
        row[name] = decodeValue(f, value);
      });
      // Request keys are unique across all workspaces: a copy gets new ones.
      for (const f of fields.values()) {
        if (f.isUnique && !f.isId && f.type === "String" && !fkFields.has(f.name) && typeof row[f.name] === "string" && row[f.name] === raw[t.fields.indexOf(f.name)]) row[f.name] = randomUUID();
      }
      if (pk && row[pk.name] === undefined) throw Error(`A ${model} record in the backup has no ID.`);
      rows.push(row);
    }
    restored.set(model, rows);
  }

  // Members: only people on this platform who can join workspaces.
  const memberships = (restored.get("WorkspaceMembership") ?? []).filter((r) => members.has(String(r.userId)));
  restored.set("WorkspaceMembership", memberships);
  const kept = new Set(memberships.map((r) => String(r.id)));
  // An employee's sign-in goes only to that person, never to whoever restores.
  for (const r of restored.get("Employee") ?? []) if (r.userId && !members.has(String(r.userId))) r.userId = null;
  if (restored.has("MembershipPermission")) restored.set("MembershipPermission", restored.get("MembershipPermission")!.filter((r) => kept.has(String(r.membershipId)) && knownPerms.has(String(r.permissionId))));
  if (restored.has("RolePermission")) restored.set("RolePermission", restored.get("RolePermission")!.filter((r) => knownPerms.has(String(r.permissionId))));

  // Every reference must point to a restored record, a person or a permission.
  const keys = new Map<string, Set<string>>();
  const keyOf = (model: string, fields: readonly string[], r: Row) => fields.map((f) => String(r[f])).join("|");
  const keysFor = (model: string, fields: readonly string[]) => {
    const k = model + ":" + fields.join(",");
    if (!keys.has(k)) keys.set(k, new Set((restored.get(model) ?? []).map((r) => keyOf(model, fields, r))));
    return keys.get(k)!;
  };
  const userIds = new Set([...map.entries()].filter(([old]) => body.users.some((u) => u.id === old)).map(([, id]) => id));
  userIds.add(target.actorId);
  for (const { model } of tables) {
    for (const rel of relations(MODEL.get(model)!)) {
      const from = rel.relationFromFields!, to = rel.relationToFields!;
      for (const r of restored.get(model)!) {
        if (from.some((f) => r[f] === null || r[f] === undefined)) continue;
        const value = from.map((f) => String(r[f])).join("|");
        const ok =
          rel.type === "Workspace" ? value === newWs || (from.length > 1 && value.startsWith(newWs)) :
          rel.type === "User" ? userIds.has(value) :
          rel.type === "Permission" ? knownPerms.has(value) :
          keysFor(rel.type, to).has(value);
        if (!ok) throw Error(`The backup's ${model} records refer to a ${rel.type} that isn't in it (${rel.name}).`);
      }
    }
  }

  // The new workspace itself.
  const w = body.workspace;
  const wsFields = new Map(scalars(MODEL.get("Workspace")!).map((f) => [f.name, f]));
  const keep = ["companyName", "companyEmail", "country", "defaultCurrency", "fyStartMonth", "timeZone"];
  await db.workspace.create({
    data: {
      id: newWs, name: target.name, code: target.code.toUpperCase(), status: "ACTIVE", createdById: target.actorId,
      ...Object.fromEntries(keep.filter((k) => w[k] !== undefined).map((k) => [k, decodeValue(wsFields.get(k)!, w[k])])),
    } as Prisma.WorkspaceUncheckedCreateInput,
  });

  // The period lock goes back on last: journals can't be inserted into a locked period.
  const settings = restored.get("WorkspaceSettings")?.[0];
  const closedThrough = settings?.closedThrough ?? null;
  if (settings) settings.closedThrough = null;
  // A copy mustn't make or email invoices alongside the original: its recurring invoices wait to be started again.
  for (const r of restored.get("RecurringInvoice") ?? []) if (r.status === "ACTIVE") r.status = "PAUSED";

  let records = 0;
  for (const { model } of tables) {
    const m = MODEL.get(model)!;
    let rows = restored.get(model)!;
    if (!rows.length) continue;
    // Records that point to others of their own kind (an original invoice, a reversed entry, a parent group) go in after them.
    const self = relations(m).filter((r) => r.type === model).map((r) => ({ from: r.relationFromFields![0], to: r.relationToFields![0] }));
    if (self.length) rows = parentsFirst(rows, self);
    const columns = Object.keys(rows[0]).length || 1;
    const batch = Math.max(1, Math.min(1000, Math.floor(30000 / columns)));
    for (let i = 0; i < rows.length; i += batch) await delegate(db, model).createMany({ data: rows.slice(i, i + batch) });
    records += rows.length;
  }
  if (closedThrough) await db.workspaceSettings.update({ where: { workspaceId: newWs }, data: { closedThrough: closedThrough as Date } });
  return { workspaceId: newWs, records, unmatched: unmatched.sort() };
}

const isAutoIncrement = (f: Field) => typeof f.default === "object" && f.default !== null && !Array.isArray(f.default) && (f.default as { name?: string }).name === "autoincrement";

/** Orders rows so a row comes after the rows of the same table it points to. */
function parentsFirst(rows: Row[], links: { from: string; to: string }[]): Row[] {
  const index = new Map<string, Row>();
  for (const l of links) for (const r of rows) index.set(l.to + ":" + String(r[l.to]), r);
  const out: Row[] = [];
  const seen = new Set<Row>();
  const place = (r: Row, depth: number) => {
    if (seen.has(r)) return;
    if (depth > rows.length) throw Error("The backup's records refer to each other in a loop.");
    seen.add(r);
    for (const l of links) {
      const v = r[l.from];
      const parent = v === null || v === undefined ? undefined : index.get(l.to + ":" + String(v));
      if (parent && parent !== r) place(parent, depth + 1);
    }
    out.push(r);
  };
  for (const r of rows) place(r, 0);
  return out;
}
