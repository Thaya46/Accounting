/**
 * Reads Tally's XML exports. They aren't quite standard XML: files are often UTF-16, names can hold control
 * characters written as "&#4;", and a month's vouchers can run to tens of megabytes. So this scans the text
 * once and hands over one record (a LEDGER, a VOUCHER…) at a time, instead of building the whole file.
 * Runs in the browser and on the server.
 */

export type XmlNode = { name: string; attrs: Record<string, string>; text: string; children: XmlNode[] };

/** The text of a file, whatever Tally saved it as: UTF-16 (either order), UTF-8 or the Windows code page. */
export function decodeText(bytes: Uint8Array): string {
  const as = (encoding: string, fatal = false) => new TextDecoder(encoding, { fatal }).decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return as("utf-16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return as("utf-16be");
  // No byte order mark: "<" followed by a zero byte (or the other way round) is still UTF-16.
  if (bytes.length > 3 && bytes[1] === 0 && bytes[3] === 0) return as("utf-16le");
  if (bytes.length > 3 && bytes[0] === 0 && bytes[2] === 0) return as("utf-16be");
  try {
    return as("utf-8", true);
  } catch {
    return as("windows-1252");
  }
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]{2,4}));/g, (whole, d: string, h: string, n: string) => {
    if (n) return NAMED[n.toLowerCase()] ?? whole;
    const code = d ? Number(d) : parseInt(h, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

function attributes(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!source.includes("=")) return out;
  for (const m of source.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1].toUpperCase()] = decodeEntities(m[2] ?? m[3] ?? "");
  return out;
}

/** Where a tag starting at `from` ends: the ">" that isn't inside a quoted attribute. */
function tagEnd(xml: string, from: number): number {
  const gt = xml.indexOf(">", from);
  if (gt < 0) return -1;
  const quote = xml.indexOf('"', from);
  if (quote < 0 || quote > gt) return gt;
  let q = "";
  for (let i = from; i < xml.length; i++) {
    const c = xml[i];
    if (q) {
      if (c === q) q = "";
    } else if (c === '"' || c === "'") q = c;
    else if (c === ">") return i;
  }
  return -1;
}

export type Found = { node: XmlNode; /** How far into the text the record ends. */ at: number };

/**
 * Every element with one of these names (upper case), with everything inside it. `cut` is set when the text
 * ends in the middle of one, as a half-copied file does.
 */
export function* records(xml: string, wanted: ReadonlySet<string>, state: { cut?: boolean } = {}): Generator<Found> {
  let i = 0;
  const stack: XmlNode[] = [];
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) break;
    if (stack.length && lt > i) stack[stack.length - 1].text += xml.slice(i, lt);
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      i = end < 0 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (stack.length) stack[stack.length - 1].text += (end < 0 ? xml.slice(lt + 9) : xml.slice(lt + 9, end)).replaceAll("&", "&amp;");
      i = end < 0 ? xml.length : end + 3;
      continue;
    }
    const next = xml[lt + 1];
    // Not a tag at all: a stray "<" in a name or narration.
    if (next !== "/" && next !== "?" && next !== "!" && !/[A-Za-z_]/.test(next ?? "")) {
      if (stack.length) stack[stack.length - 1].text += "&lt;";
      i = lt + 1;
      continue;
    }
    const end = tagEnd(xml, lt);
    if (end < 0) {
      if (stack.length) state.cut = true;
      return;
    }
    i = end + 1;
    if (next === "?" || next === "!") continue;
    if (next === "/") {
      if (!stack.length) continue;
      const name = xml.slice(lt + 2, end).trim().toUpperCase();
      let at = stack.length - 1;
      while (at >= 0 && stack[at].name !== name) at--;
      if (at < 0) continue;
      // Tags left open inside it end with it.
      while (stack.length > at) {
        const node = stack.pop()!;
        node.text = clean(node.text);
        if (!stack.length) yield { node, at: i };
      }
      continue;
    }
    const closed = xml[end - 1] === "/";
    const inner = xml.slice(lt + 1, closed ? end - 1 : end);
    const space = inner.search(/\s/);
    const name = (space < 0 ? inner : inner.slice(0, space)).toUpperCase();
    if (!stack.length && !wanted.has(name)) continue;
    const node: XmlNode = { name, attrs: space < 0 ? {} : attributes(inner.slice(space)), text: "", children: [] };
    if (stack.length) stack[stack.length - 1].children.push(node);
    if (!closed) stack.push(node);
    else if (!stack.length) yield { node, at: i };
  }
  if (stack.length) state.cut = true;
}

/** Tally marks its own words ("Primary", "Not Applicable") with a control character. */
export const MARK = "\u0004";
const clean = (raw: string) => decodeEntities(raw).replace(/[\u0000-\u0003\u0005-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();

export const child = (n: XmlNode, name: string): XmlNode | undefined => n.children.find((c) => c.name === name);
export const list = (n: XmlNode, name: string): XmlNode[] => n.children.filter((c) => c.name === name);

/** An element's text in a record; "" when it's missing or one of Tally's own words. */
export function text(n: XmlNode | undefined, ...names: string[]): string {
  if (!n) return "";
  for (const name of names) {
    const v = child(n, name)?.text ?? "";
    if (v && !v.startsWith(MARK)) return v.replace(/\s+/g, " ").trim();
  }
  return "";
}
export const yes = (n: XmlNode | undefined, name: string) => /^(yes|true|1)$/i.test(text(n, name));
