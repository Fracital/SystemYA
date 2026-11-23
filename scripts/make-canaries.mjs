import { readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Writes canaries.json: every string that must never appear in a served file, because it names or
 * identifies the browser page's proxy (STomp, its epoxy and libcurl transports, the powerMouse UI,
 * Wisp, and the bare and UV stacks website2 used). The names come from the sources the build
 * copies or bundles, so a new STomp nightly's names are one `npm run canaries` away; the fixed
 * list below holds the package names, config keys, hosts and URLs no token scan finds.
 *
 * scripts/check-leaks.mjs scans the protected dist/ for each canary in plain, base64 and
 * URL-encoded form, so a canary must be long enough that encrypted string pools (base64 text)
 * cannot spell it by chance: at least 8 characters, or 5 when it holds a character base64 never
 * uses (`$`, `:`, a space, ...).
 */

/** What makes a token the proxy's. */
export const STEMS =
  /stomp|wisp|epoxy|libcurl|powermouse|sysce|bare-?mux|bareserver|bare-server|ultraviolet|scramjet|__uv|tomphttp/i;

/** Where the served proxy comes from, and the reason a token from there is a canary. */
const SOURCES = [
  ["node_modules/@sysce/stomp/dist", "STomp runtime name"],
  [
    "node_modules/@mercuryworkshop/epoxy-transport/dist",
    "epoxy transport name",
  ],
  [
    "node_modules/@mercuryworkshop/libcurl-transport/dist",
    "libcurl transport name",
  ],
  ["vendor/powermouse/demo/public", "powerMouse UI name"],
  ["src/systemya", "SystemYA's proxy glue"],
  ["src/fracital", "SystemYA's proxy glue"],
  ["src/lib", "website2 proxy glue"],
];

/** Names, keys, hosts and URLs a token scan cannot find, or finds only in pieces. */
const FIXED = [
  ["@sysce/stomp", "STomp package"],
  ["@mercuryworkshop/epoxy-transport", "epoxy package"],
  ["@mercuryworkshop/libcurl-transport", "libcurl package"],
  ["@mercuryworkshop/bare-mux", "bare-mux package"],
  ["@mercuryworkshop/bare-as-module3", "bare package"],
  ["@mercuryworkshop/scramjet", "Scramjet package"],
  ["@titaniumnetwork-dev/ultraviolet", "UV package"],
  ["@tomphttp/bare-server-node", "bare server package"],
  ["Fracital/powerMouse", "powerMouse repository"],
  ["github.com/Fracital/powerMouse", "powerMouse repository"],
  ["Fracital/STomp", "STomp repository"],
  ["holywisp.fracit.al", "Wisp relay host"],
  ["wss://holywisp", "Wisp relay URL"],
  ["stomp.fracit.al", "STomp host"],
  ["systemya.fracit.al", "the site's real host"],
  ["torDirectory", "stomp-config.json key"],
  ["webTransport", "stomp-config.json key"],
  // the runtime's fixed folders before prepare-stomp.mjs minted them per build
  ["/vendor/rt/", "STomp runtime path"],
  ["/vendor/rs/", "STomp Tor runtime path"],
  ["__uv$config", "UV global"],
  ["uv.bundle.js", "UV script"],
  ["uv.config.js", "UV config script"],
  ["uv.handler.js", "UV script"],
  ["uv.client.js", "UV script"],
  ["uv.sw.js", "UV service worker"],
  ["/uv/service/", "UV prefix"],
  ["BareMuxConnection", "bare-mux global"],
  ["/baremux/", "bare-mux path"],
  ["/api/wisp", "website2 Wisp path"],
  ["/api/bare", "website2 bare path"],
  ["$scramjet", "Scramjet global"],
  ["ScramjetController", "Scramjet global"],
  ["wispServer", "website2 config key"],
  ["bareServer", "website2 config key"],
];

/** The short names, caught where text shows them as words: base64 cannot spell any of these. */
const WORDS = [
  "STomp",
  "Stomp",
  "stomp",
  "STOMP",
  "Wisp",
  "wisp",
  "WISP",
  "epoxy",
  "Epoxy",
  "libcurl",
  "powerMouse",
];
const AROUND = [
  [" ", ""],
  ["", " "],
  ["", ":"],
  ["/", ""],
  ["", "/"],
  ['"', ""],
  ["", '"'],
  ["'", ""],
  ["", "'"],
  [">", ""],
  ["", "<"],
  ["=", ""],
  ["", "_"],
  ["_", ""],
  ["", "-"],
  ["-", ""],
  ["$", ""],
  ["", "$"],
];

const BASE64 = /^[A-Za-z0-9+/=_-]*$/;

/** Long enough that no encrypted pool spells it by chance (see the header). */
export function usable(value) {
  return value.length >= 8 || (value.length >= 5 && !BASE64.test(value));
}

const TEXT = /\.(?:m?js|html|json|css|ts|webmanifest|wasm)$/;

async function* files(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      // the demo's own test pages are not served
      if (entry.name === "test" || entry.name === "node_modules") continue;
      yield* files(path);
    } else if (TEXT.test(entry.name) && !entry.name.endsWith(".d.ts"))
      yield path;
  }
}

/** Identifier-like runs in a file that hold a stem, without long base64 runs. */
export function tokens(text, wasm = false) {
  const found = new Set();
  // a wasm name starts with a letter or `_`; the byte before it is its length
  const run = wasm ? /[A-Za-z_][A-Za-z0-9_]{4,79}/g : /[A-Za-z0-9_$-]{5,80}/g;
  for (const [token] of text.matchAll(run)) {
    const value = token.replace(/^-+|-+$/g, "");
    if (STEMS.test(value) && usable(value)) found.add(value);
  }
  return found;
}

export async function makeCanaries(root = process.cwd()) {
  const canaries = new Map();
  const add = (value, reason) => {
    if (!usable(value))
      throw new Error(`Canary too short to scan safely: ${value}`);
    if (!canaries.has(value)) canaries.set(value, reason);
  };
  for (const [value, reason] of FIXED) add(value, reason);
  const config = JSON.parse(
    await readFile(join(root, "src/systemya/stomp-config.json"), "utf8"),
  );
  add(config.wisp, "Wisp relay URL (stomp-config.json)");
  add(
    config.wisp.replace(/^wss:\/\//, ""),
    "Wisp relay URL (stomp-config.json)",
  );
  for (const word of WORDS)
    for (const [before, after] of AROUND) {
      // `/wisp`, `_wisp` and the like are base64 text too short to scan; their longer tokens are in
      const value = `${before}${word}${after}`;
      if (usable(value)) add(value, `the name ${word} as a word`);
    }
  for (const [dir, reason] of SOURCES) {
    const path = join(root, dir);
    if (!existsSync(path)) throw new Error(`Canary source missing: ${dir}`);
    for await (const file of files(path)) {
      const text = (await readFile(file)).toString("latin1");
      for (const value of tokens(text, file.endsWith(".wasm")))
        add(value, `${reason} (${relative(root, file)})`);
    }
  }
  return [...canaries]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([value, reason]) => ({ value, reason }));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const out = resolve(process.argv[2] ?? "canaries.json");
  const canaries = await makeCanaries();
  await writeFile(out, `${JSON.stringify({ canaries }, null, 2)}\n`);
  console.log(`${canaries.length} canaries written to ${out}`);
}
