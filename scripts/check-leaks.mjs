import { readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The leak gate's scan: every served file (pages, scripts, the service worker and workers, wasm,
 * JSON, gzip data, unpacked as the page unpacks it) is searched for each canary in canaries.json
 * (scripts/make-canaries.mjs) as written, in base64 (standard and URL-safe, at each of the three
 * byte alignments) and URL-encoded (encodeURIComponent, and every byte as %XX in either case). A
 * file with %XX escapes is also read with them decoded, so a canary escaped only in part (`%5F`
 * for `_`) is found too. Matching is exact and case-sensitive.
 */

/** The base64 text that spells `bytes` wherever they sit in an encoded run: for each of the three
 * alignments, the characters that depend on these bytes alone. */
export function base64Forms(bytes) {
  const forms = new Set();
  const n = bytes.length;
  for (let k = 0; k < 3; k++) {
    const padded = Buffer.concat([Buffer.alloc(k), bytes, Buffer.alloc(2)]);
    const text = padded.toString("base64");
    const fragment = text.slice(
      Math.ceil((8 * k) / 6),
      Math.floor((8 * (k + n)) / 6),
    );
    // a fragment this short could turn up in any long base64 run
    if (fragment.length < 8) continue;
    forms.add(fragment);
    forms.add(fragment.replace(/\+/g, "-").replace(/\//g, "_"));
  }
  return [...forms];
}

/** Every form of one canary the scan looks for, with what each form is. */
export function canaryForms(value) {
  const bytes = Buffer.from(value, "utf8");
  const forms = [[value, "plain"]];
  const component = encodeURIComponent(value);
  if (component !== value) forms.push([component, "URL-encoded"]);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0"));
  forms.push([hex.map((h) => `%${h.toUpperCase()}`).join(""), "URL-encoded"]);
  forms.push([hex.map((h) => `%${h}`).join(""), "URL-encoded"]);
  for (const form of base64Forms(bytes)) forms.push([form, "base64"]);
  return forms;
}

const GRAM = 4;

/** A matcher for many literals at once: candidates by their first four bytes. */
export function compile(canaries) {
  const byGram = new Map();
  for (const { value, reason } of canaries)
    for (const [form, encoding] of canaryForms(value)) {
      const pattern = Buffer.from(form, "utf8").toString("latin1");
      if (pattern.length < GRAM) throw new Error(`Canary too short: ${value}`);
      const gram = pattern.slice(0, GRAM);
      if (!byGram.has(gram)) byGram.set(gram, []);
      byGram.get(gram).push({ pattern, value, reason, encoding });
    }
  return (bytes) => {
    const text = bytes.toString("latin1");
    const hits = [];
    for (let i = 0; i + GRAM <= text.length; i++) {
      const list = byGram.get(text.slice(i, i + GRAM));
      if (!list) continue;
      for (const entry of list)
        if (text.startsWith(entry.pattern, i)) hits.push({ ...entry, at: i });
    }
    return hits;
  };
}

/** The bytes a served file holds as the browser and the page read them. */
function* contents(path, bytes) {
  const views = [["", bytes]];
  if (path.endsWith(".gz")) views.push([" (unpacked)", gunzipSync(bytes)]);
  for (const [label, data] of views) {
    yield [label, data];
    if (ESCAPE.test(data.toString("latin1")))
      yield [`${label} (%XX decoded)`, percentDecoded(data)];
  }
}

const ESCAPE = /%[0-9A-Fa-f]{2}/;

/** The bytes with every %XX escape replaced by the byte it stands for. */
export function percentDecoded(bytes) {
  return Buffer.from(
    bytes
      .toString("latin1")
      .replace(/%([0-9A-Fa-f]{2})/g, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16)),
      ),
    "latin1",
  );
}

export function scanDist(dir, canaries) {
  const match = compile(canaries);
  const leaks = [];
  let files = 0;
  for (const name of readdirSync(dir, { recursive: true })) {
    const path = join(dir, String(name));
    let bytes;
    try {
      bytes = readFileSync(path);
    } catch (error) {
      if (error.code === "EISDIR") continue;
      throw error;
    }
    files++;
    // a decoded view reports only what the view it came from did not show
    const seen = new Set();
    for (const [label, data] of contents(path, bytes)) {
      const hits = match(data);
      const base = label.replace(/ \(%XX decoded\)$/, "");
      for (const hit of hits) {
        if (label !== base && seen.has(`${base}\0${hit.value}`)) continue;
        leaks.push({
          file: `${relative(dir, path)}${label}`,
          path: String(name),
          ...hit,
        });
      }
      for (const hit of hits) seen.add(`${label}\0${hit.value}`);
    }
  }
  return { files, leaks };
}

export function loadCanaries(path) {
  const { canaries } = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(canaries) || !canaries.length)
    throw new Error(`No canaries in ${path}`);
  return canaries;
}

/** One line per file and canary, with the encodings it was found in and how often. */
export function summarize(leaks) {
  const groups = new Map();
  for (const leak of leaks) {
    const key = `${leak.file}\0${leak.value}`;
    const group = groups.get(key) ?? {
      file: leak.file,
      value: leak.value,
      reason: leak.reason,
      encodings: new Map(),
    };
    group.encodings.set(
      leak.encoding,
      (group.encodings.get(leak.encoding) ?? 0) + 1,
    );
    groups.set(key, group);
  }
  return [...groups.values()].map(
    (g) =>
      `${g.file}: ${JSON.stringify(g.value)} ${[...g.encodings].map(([e, n]) => `${e} x${n}`).join(", ")} (${g.reason})`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const dir = resolve(process.argv[2] ?? "dist");
  const list = resolve(process.argv[3] ?? "canaries.json");
  const canaries = loadCanaries(list);
  const { files, leaks } = scanDist(dir, canaries);
  for (const line of summarize(leaks)) console.error(line);
  if (leaks.length) {
    const distinct = new Set(leaks.map((l) => l.value)).size;
    const where = new Set(leaks.map((l) => l.path)).size;
    console.error(
      `Leak gate: ${distinct} of ${canaries.length} canaries found ${leaks.length} times in ${where} of ${files} served files`,
    );
    process.exit(1);
  }
  console.log(
    `Leak gate: no canary in ${files} served files (${canaries.length} canaries, plain, base64 and URL-encoded)`,
  );
}
