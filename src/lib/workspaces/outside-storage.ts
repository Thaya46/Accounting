/**
 * Storage outside the database for copies of the automatic backups: Amazon S3, or any service that speaks its
 * API. The site only ever adds files. It never lists, reads or deletes, so the key it holds needs no more
 * than that, and someone who got into this site couldn't remove the copies.
 */
import { createHash, createHmac } from "node:crypto";
import { env } from "@/lib/env";

export type OutsideStorage = { origin: string; host: string; region: string; bucket: string; keyId: string; secret: string; folder: string; /** "Mumbai, India", when the region is a known one. */ place: string | null };

/** Something to tell the Super Admin in plain words. `setup`: the same for every file until the settings are corrected. */
export class OutsideStorageError extends Error {
  constructor(message: string, readonly setup = false) {
    super(message);
  }
}

/** Data centres in India, by the region name each service uses. */
const IN_INDIA: Record<string, string> = {
  "ap-south-1": "Mumbai, India",
  "ap-south-2": "Hyderabad, India",
  "asia-south1": "Mumbai, India",
  "asia-south2": "Delhi, India",
  blr1: "Bengaluru, India",
  "in-maa-1": "Chennai, India",
  "in-bom-1": "Mumbai, India",
};
export const placeOf = (region: string) => IN_INDIA[region.toLowerCase()] ?? null;

const VARIABLES = { region: "BACKUP_STORAGE_REGION", bucket: "BACKUP_STORAGE_BUCKET", keyId: "BACKUP_STORAGE_KEY_ID", secret: "BACKUP_STORAGE_SECRET" } as const;
export type OutsideSetup = { storage: OutsideStorage | null; /** Variables still to be set, once some are. */ missing: string[]; problem: string | null };

/** The storage as set up on the server, or what is missing. */
export function outsideStorage(): OutsideSetup {
  const v = env.backupStorage;
  const missing = (Object.keys(VARIABLES) as (keyof typeof VARIABLES)[]).filter((k) => !v[k]).map((k) => VARIABLES[k]);
  if (missing.length) return { storage: null, missing: missing.length === 4 ? [] : missing, problem: null };
  const bad = (problem: string): OutsideSetup => ({ storage: null, missing: [], problem });
  if (!/^[a-z0-9-]{2,40}$/i.test(v.region)) return bad("BACKUP_STORAGE_REGION should be a region's short name, such as ap-south-1.");
  if (!/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(v.bucket)) return bad("BACKUP_STORAGE_BUCKET should be the bucket's name only, without a slash or an address.");
  let url: URL;
  try {
    url = new URL(v.endpoint || `https://s3.${v.region}.amazonaws.com`);
  } catch {
    return bad("BACKUP_STORAGE_ENDPOINT should be a web address, such as https://s3.ap-south-1.amazonaws.com.");
  }
  // Salaries and PAN numbers travel in these files. Plain http is only for a storage server on this computer.
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) return bad("BACKUP_STORAGE_ENDPOINT must start with https://.");
  if (url.pathname !== "/" || url.search) return bad("BACKUP_STORAGE_ENDPOINT should end after the server's name: the bucket goes in BACKUP_STORAGE_BUCKET.");
  const folder = v.folder.split("/").map((p) => p.trim().replace(/[^\w.-]+/g, "-")).filter((p) => p && !/^\.+$/.test(p)).join("/");
  return { storage: { origin: url.origin, host: url.host, region: v.region, bucket: v.bucket, keyId: v.keyId, secret: v.secret, folder, place: placeOf(v.region) }, missing: [], problem: null };
}

// ───────────────────────────── Signing (AWS Signature Version 4) ─────────────────────────────

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();
const encodePart = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export const encodePath = (path: string) => path.split("/").map(encodePart).join("/");

/** The Authorization header for a request without a query. `headers` must hold every header to sign, with host and x-amz-date. */
export function authorization(r: { method: string; path: string; headers: Record<string, string>; bodyHash: string; region: string; keyId: string; secret: string }) {
  const headers = Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")] as const).sort(([a], [b]) => (a < b ? -1 : 1));
  const time = headers.find(([k]) => k === "x-amz-date")![1], day = time.slice(0, 8);
  const names = headers.map(([k]) => k).join(";");
  const request = [r.method, encodePath(r.path), "", ...headers.map(([k, v]) => `${k}:${v}`), "", names, r.bodyHash].join("\n");
  const scope = `${day}/${r.region}/s3/aws4_request`;
  const key = ["s3", "aws4_request"].reduce((k, part) => hmac(k, part), hmac(hmac(`AWS4${r.secret}`, day), r.region));
  const signature = createHmac("sha256", key).update(["AWS4-HMAC-SHA256", time, scope, sha256(request)].join("\n")).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${r.keyId}/${scope},SignedHeaders=${names},Signature=${signature}`;
}

// ───────────────────────────── Saving a file ─────────────────────────────

function explain(status: number, code: string, s: OutsideStorage): OutsideStorageError {
  switch (code) {
    case "NoSuchBucket":
      return new OutsideStorageError(`There is no bucket called "${s.bucket}" in this storage. Check BACKUP_STORAGE_BUCKET.`, true);
    case "InvalidAccessKeyId":
      return new OutsideStorageError("The storage doesn't know this access key. Check BACKUP_STORAGE_KEY_ID.", true);
    case "SignatureDoesNotMatch":
      return new OutsideStorageError("The secret doesn't belong to this access key. Check BACKUP_STORAGE_SECRET.", true);
    case "AccessDenied":
      return new OutsideStorageError(`The access key may not save files in "${s.bucket}". Allow it to add files (s3:PutObject) there.`, true);
    case "PermanentRedirect":
    case "TemporaryRedirect":
    case "AuthorizationHeaderMalformed":
    case "IllegalLocationConstraintException":
      return new OutsideStorageError(`The bucket "${s.bucket}" is in another region than ${s.region}. Check BACKUP_STORAGE_REGION.`, true);
    case "RequestTimeTooSkewed":
      return new OutsideStorageError("The storage and this server don't agree on the time, so the file was refused.");
  }
  if (status === 403) return explain(403, "AccessDenied", s);
  if (status >= 300 && status < 400) return explain(status, "PermanentRedirect", s);
  if (status === 429 || status >= 500) return new OutsideStorageError(`The storage is busy or down (HTTP ${status}).`);
  return new OutsideStorageError(`The storage refused the file (HTTP ${status}${code ? `, ${code}` : ""}).`);
}

/**
 * Saves one file under the storage folder and returns its full path there. The storage checks the file against
 * the signed checksum, so a success means it arrived whole. A busy storage or a lost connection is tried once more.
 */
export async function putOutside(s: OutsideStorage, name: string, body: Uint8Array, { type = "application/octet-stream", timeoutMs = 60_000 } = {}): Promise<string> {
  const file = [s.folder, name].filter(Boolean).join("/");
  const path = `/${s.bucket}/${file}`, bodyHash = sha256(body), until = Date.now() + timeoutMs;
  const attempt = async (): Promise<OutsideStorageError | null> => {
    const signed = { host: s.host, "content-type": type, "x-amz-content-sha256": bodyHash, "x-amz-date": new Date().toISOString().replace(/[-:]|\.\d{3}/g, "") };
    const { host: _host, ...headers } = signed;
    let res: Response;
    try {
      res = await fetch(s.origin + encodePath(path), {
        method: "PUT",
        headers: { ...headers, authorization: authorization({ method: "PUT", path, headers: signed, bodyHash, region: s.region, keyId: s.keyId, secret: s.secret }) },
        body: body as Uint8Array<ArrayBuffer>,
        redirect: "manual",
        signal: AbortSignal.timeout(Math.max(1000, until - Date.now())),
      });
    } catch (e) {
      const slow = e instanceof Error && e.name === "TimeoutError";
      return new OutsideStorageError(slow ? `The storage at ${s.host} didn't answer in time.` : `The storage at ${s.host} can't be reached.`);
    }
    const text = res.ok ? "" : (await res.text().catch(() => "")).slice(0, 4000);
    if (res.ok) return null;
    return explain(res.status, /<Code>\s*([A-Za-z0-9.]+)\s*<\/Code>/.exec(text)?.[1] ?? "", s);
  };
  let error = await attempt();
  if (error && !error.setup && until - Date.now() > 3000) {
    await new Promise((r) => setTimeout(r, 1000));
    error = await attempt();
  }
  if (error) throw error;
  return file;
}
