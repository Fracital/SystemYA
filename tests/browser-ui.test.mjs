import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transform } from "esbuild";
import {
  NAME_ONLY,
  OPTIONAL,
  RUNTIME,
  PAGE_FILES,
  assetKeys,
  mintDirectories,
  mintHelperNames,
  prepareStomp,
  pruneRuntimeFolders,
  syncDirectory,
} from "../scripts/prepare-stomp.mjs";
import {
  applyPatches,
  missingReferences,
  patches,
  preparePowerMouse,
  uiFeatures,
} from "../scripts/prepare-powermouse.mjs";
import {
  NAME_WORDS,
  PAGE_WORDS,
  checkNeutralDist,
  visibleAttributes,
  visibleText,
} from "../scripts/check-neutral-dist.mjs";
import {
  decodeTarget,
  frameHash,
  proxyHash,
  readProxyHash,
} from "../src/systemya/proxy-hash.ts";

const root = new URL("../", import.meta.url);
const source = (name) => readFile(new URL(name, root), "utf8");
// A local upstream checkout can be tested before a nightly updates the
// submodule. Ordinary runs still validate exactly the pinned source.
const demo = process.env.SYSTEMYA_POWERMOUSE_WORKTREE
  ? new URL(
      "./",
      pathToFileURL(
        resolve(
          process.env.SYSTEMYA_POWERMOUSE_WORKTREE,
          "demo/public/index.html",
        ),
      ),
    )
  : new URL("vendor/powermouse/demo/public/", root);
const haveDemo = existsSync(new URL("pm/main.js", demo));
const config = JSON.parse(await source("src/systemya/stomp-config.json"));

/** A fake @sysce/stomp dist/ and transports: every file the real ones have, tiny. */
async function fixture(dir) {
  const dist = join(dir, "package/dist");
  const epoxy = join(dir, "epoxy");
  await mkdir(dist, { recursive: true });
  await mkdir(join(epoxy, "h3"), { recursive: true });
  const defaults = Object.fromEntries(
    Object.entries(RUNTIME).map(([key, [file]]) => [key, file]),
  );
  for (const [file] of [
    ...Object.values(RUNTIME),
    ...Object.values(PAGE_FILES),
  ])
    await writeFile(
      join(dist, file),
      `// ${file} ${JSON.stringify(defaults).replace(/"(\w+)":/g, "$1:")}\n//# sourceMappingURL=${file}.map\n`,
    );
  await writeFile(join(dist, "codec.wasm"), "unused ".repeat(10));
  await writeFile(join(dist, "Controller.js.map"), "{}".repeat(30));
  await writeFile(
    join(epoxy, "index.mjs"),
    `// epoxy loads new URL("epoxy.wasm", import.meta.url) `.repeat(2),
  );
  await writeFile(join(epoxy, "epoxy.wasm"), "wasm ".repeat(20));
  await writeFile(
    join(epoxy, "h3/stomp_h3.js"),
    `// h3 loads new URL("stomp_h3_bg.wasm", import.meta.url) `.repeat(2),
  );
  await writeFile(join(epoxy, "h3/stomp_h3_bg.wasm"), "wasm ".repeat(20));
  const libcurl = join(dir, "libcurl.mjs");
  await writeFile(libcurl, "// libcurl ".repeat(10));
  return { source: dist, epoxy, libcurl, directory: "/vendor/0a1b2c3d/" };
}

test("the runtime ships under short stamped names that change every build", async () => {
  const dir = await mkdtemp(join(tmpdir(), "systemya-rt-"));
  try {
    const inputs = await fixture(dir);
    const destination = join(dir, "public/vendor/rt");
    const first = await prepareStomp({ ...inputs, destination });
    const before = await stat(destination);
    const second = await prepareStomp({ ...inputs, destination });
    assert.notEqual(first.stamp, second.stamp);
    // synced in place: the folder stays (a running dev server keeps serving it), the old
    // build's files go
    assert.equal((await stat(destination)).ino, before.ino);
    const files = (await readdir(destination, { recursive: true })).filter(
      (name) => /\.\w+$/.test(name),
    );
    assert.deepEqual(files.sort(), [...second.files].sort());
    for (const name of second.files) {
      assert.doesNotMatch(name, NAME_WORDS, name);
      assert.doesNotMatch(name, /\.mjs$/, name);
      assert.ok(name.includes(`.${second.stamp}.`), name);
      assert.ok(!first.files.includes(name), name);
    }
    assert.deepEqual(
      Object.keys(second.assets).sort(),
      Object.keys(RUNTIME).sort(),
    );
    assert.equal(second.assets.serviceWorker, `sw.${second.stamp}.js`);
    assert.equal(second.page.module, `ap.${second.stamp}.js`);
    // epoxy and stomp-h3 are told their wasm's new names, and no file names its source map
    const ln = await readFile(
      join(destination, second.transport.epoxy),
      "utf8",
    );
    assert.match(ln, new RegExp(`"ln\\.${second.stamp}\\.wasm"`));
    assert.doesNotMatch(ln, /epoxy\.wasm/);
    const h3 = await readFile(join(destination, second.transport.h3), "utf8");
    assert.match(h3, new RegExp(`q3\\.${second.stamp}\\.wasm`));
    assert.doesNotMatch(h3, /stomp_h3_bg/);
    const sw = await readFile(
      join(destination, second.assets.serviceWorker),
      "utf8",
    );
    assert.doesNotMatch(sw, /sourceMappingURL/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the runtime's folders get new neutral names every build, and old ones are pruned", async () => {
  const seen = new Set();
  for (let i = 0; i < 20; i++) {
    const { directory, torDirectory } = mintDirectories("/vendor/");
    for (const path of [directory, torDirectory]) {
      assert.match(path, /^\/vendor\/[0-9a-f]{8}\/$/);
      assert.doesNotMatch(path, NAME_WORDS);
      assert.ok(!seen.has(path), path);
      seen.add(path);
    }
    assert.notEqual(directory, torDirectory);
  }
  assert.throws(() => mintDirectories("vendor"), /runtimeRoot/);
  const dir = await mkdtemp(join(tmpdir(), "systemya-prune-"));
  try {
    for (const name of [
      "rt",
      "rs",
      "st",
      "pl",
      "0123abcd",
      "89abcdef",
      "notes",
    ])
      await mkdir(join(dir, name, "x"), { recursive: true });
    await writeFile(join(dir, "kept.txt"), "x");
    await pruneRuntimeFolders(dir, ["89abcdef"]);
    assert.deepEqual((await readdir(dir)).sort(), [
      "89abcdef",
      "kept.txt",
      "notes",
      "pl",
    ]);
    await pruneRuntimeFolders(join(dir, "missing"), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a STomp release with an asset the build does not name stops the build", async () => {
  const dir = await mkdtemp(join(tmpdir(), "systemya-rt-"));
  try {
    const inputs = await fixture(dir);
    await writeFile(join(inputs.source, "newThing.js"), "// new ".repeat(10));
    await assert.rejects(
      prepareStomp({ ...inputs, destination: join(dir, "out") }),
      /ships newThing\.js/,
    );
    const real = await readFile(
      new URL("node_modules/@sysce/stomp/dist/Controller.js", root),
      "utf8",
    );
    // every key the installed STomp has is named, and a named key it lacks is one a newer
    // release adds (OPTIONAL)
    const keys = assetKeys(real);
    assert.deepEqual(
      keys.filter((key) => !(key in RUNTIME || key in NAME_ONLY)),
      [],
    );
    for (const key of Object.keys(RUNTIME))
      assert.ok(keys.includes(key) || OPTIONAL.has(key), key);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a STomp from before the optional assets builds without them", async () => {
  const dir = await mkdtemp(join(tmpdir(), "systemya-rt-"));
  try {
    const inputs = await fixture(dir);
    const optional = [...OPTIONAL].map((key) => RUNTIME[key]);
    for (const [file] of optional) await rm(join(inputs.source, file));
    for (const [file] of [
      ...Object.values(RUNTIME),
      ...Object.values(PAGE_FILES),
    ]) {
      if (optional.some(([gone]) => gone === file)) continue;
      const path = join(inputs.source, file);
      let text = await readFile(path, "utf8");
      for (const key of OPTIONAL)
        text = text.replace(`,${key}:"${RUNTIME[key][0]}"`, "");
      await writeFile(path, text);
    }
    const runtime = await prepareStomp({
      ...inputs,
      destination: join(dir, "out"),
    });
    for (const key of OPTIONAL) assert.ok(!(key in runtime.assets), key);
    for (const [, short] of optional)
      assert.ok(
        !runtime.files.some((name) =>
          name.startsWith(short.split(".")[0] + "."),
        ),
        short,
      );
    // the ES module twin is in dist/ but not served
    await writeFile(join(inputs.source, "omnibox.mjs"), "// esm ".repeat(10));
    await prepareStomp({ ...inputs, destination: join(dir, "out") });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a key that names no file gets a stamped name and copies nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "systemya-rt-"));
  try {
    const inputs = await fixture(dir);
    // without the key (a STomp from before the call page) there is no name for it
    const before = await prepareStomp({
      ...inputs,
      destination: join(dir, "out"),
    });
    assert.ok(!("callPage" in before.assets));
    // a STomp whose DEFAULT_ASSETS has the call page, which no file of dist/ is
    const controller = join(inputs.source, PAGE_FILES.script[0]);
    await writeFile(
      controller,
      (await readFile(controller, "utf8")).replace(
        /\}\n/,
        ',callPage:"k3v9.html"}\n',
      ),
    );
    const runtime = await prepareStomp({
      ...inputs,
      destination: join(dir, "out"),
    });
    assert.equal(runtime.assets.callPage, `pg.${runtime.stamp}.html`);
    assert.doesNotMatch(runtime.assets.callPage, NAME_WORDS);
    assert.ok(!runtime.files.includes(runtime.assets.callPage));
    assert.ok(!runtime.files.some((name) => /^(?:pg|k3v9)\./.test(name)));
    assert.deepEqual(
      (await readdir(join(dir, "out"))).sort(),
      [...runtime.files].sort(),
    );
    // a file of that name in dist/ is a file the build does not name
    await writeFile(
      join(inputs.source, "k3v9.html"),
      "<!-- page -->".repeat(5),
    );
    await assert.rejects(
      prepareStomp({ ...inputs, destination: join(dir, "out") }),
      /ships k3v9\.html/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("syncDirectory writes what changed and deletes only what is gone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "systemya-sync-"));
  try {
    await syncDirectory(
      dir,
      new Map([
        ["a.js", "1"],
        ["d/b.js", "2"],
      ]),
    );
    await syncDirectory(
      dir,
      new Map([
        ["a.js", "3"],
        ["c.js", "4"],
      ]),
    );
    assert.deepEqual((await readdir(dir)).sort(), ["a.js", "c.js"]);
    assert.equal(await readFile(join(dir, "a.js"), "utf8"), "3");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("helper names are minted per build and are not STomp's defaults", () => {
  const a = mintHelperNames();
  const b = mintHelperNames();
  assert.notDeepEqual(a, b);
  assert.equal(new Set(Object.values(a)).size, 5);
  for (const name of Object.values(a)) {
    assert.match(name, /^\$[A-Za-z]{6}$/);
    assert.ok(!["$s$j", "$s$L", "$s$N", "$P$s", "stompError"].includes(name));
  }
});

test(
  "the browser UI is the vendored demo, patched in place and fully served",
  { skip: !haveDemo && "vendor/powermouse is not checked out" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "systemya-ui-"));
    try {
      const inputs = await fixture(dir);
      const { directory, torDirectory } = mintDirectories(config.runtimeRoot);
      const runtime = await prepareStomp({
        ...inputs,
        directory,
        destination: join(dir, "public", directory),
        torDirectory,
        torDestination: join(dir, "public", torDirectory),
      });
      const names = mintHelperNames();
      const ui = await preparePowerMouse({
        runtime,
        names,
        config,
        source: fileURLToPath(demo),
        destination: join(dir, "public/ui"),
      });
      const out = join(dir, "public/ui");
      assert.match(ui.entry, new RegExp(`^/ui/ix\\.${runtime.stamp}\\.html$`));
      for (const name of ui.files) assert.doesNotMatch(name, NAME_WORDS, name);
      const html = await readFile(
        join(out, `ix.${runtime.stamp}.html`),
        "utf8",
      );
      assert.match(html, /<title>SystemYA<\/title>/);
      assert.doesNotMatch(
        html,
        /powerMouse<|STomp|\/pm\/|\/stomp\/|config\.js/,
      );
      const order = ["ct.", "sb.", "sy.", "ma."].map((prefix) =>
        html.indexOf(`/${prefix}${runtime.stamp}.js`),
      );
      assert.ok(
        order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])),
        order.join(),
      );
      const js = await readFile(join(out, `ma.${runtime.stamp}.js`), "utf8");
      // (the minifier joins it to the consts before it once it follows TOR_REQUESTED)
      const features = await uiFeatures(fileURLToPath(demo));
      if (features.torClient) {
        // Tor mode's worker has a scope of its own, with the runtime's scoped files in it
        assert.ok(
          js.includes(
            `DIRECTORY=TOR_REQUESTED?"${torDirectory}":"${directory}"`,
          ),
        );
        assert.deepEqual(
          (await readdir(join(dir, "public", torDirectory))).sort(),
          [...runtime.torFiles].sort(),
        );
        assert.ok(runtime.torFiles.includes(runtime.assets.serviceWorker));
        // the Tor client's transport, SharedWorker and wasm, under this build's names
        const tor = ["ky", "kz", "kw"].map((prefix) =>
          ui.files.find((name) =>
            new RegExp(`^${prefix}\\.${runtime.stamp}\\.(?:js|wasm)$`).test(
              name,
            ),
          ),
        );
        assert.ok(tor.every(Boolean), JSON.stringify(ui.files));
        assert.ok(js.includes(`/ui/${tor[0]}`) && js.includes(`/ui/${tor[1]}`));
        assert.doesNotMatch(js, /\/tor-client\//);
        const transport = await readFile(join(out, tor[0]), "utf8");
        assert.ok(transport.includes(`${directory}${runtime.transport.epoxy}`));
        for (const bundle of [
          transport,
          await readFile(join(out, tor[1]), "utf8"),
        ]) {
          assert.ok(bundle.includes(`./${tor[2]}`));
          assert.doesNotMatch(bundle, /tor_js_bg\.wasm/);
        }
        assert.match(
          await readFile(join(out, `sy.${runtime.stamp}.js`), "utf8"),
          /torClient:(?:!0|true)/,
        );
      } else assert.ok(js.includes(`DIRECTORY="${directory}"`));
      // no Tor-mode directory of the demo's (the Tor client's channel name, stomp-tor-client:,
      // names none)
      assert.doesNotMatch(js, /\/stomp-tor\//);
      assert.ok(js.includes(`${directory}${runtime.transport.epoxy}`));
      // frame.js calls this global of the UI's script, so the copy keeps its name
      assert.match(js, /async function navigate\(/);
      assert.match(js, /\^\\\/ui\\\/icons\\\//);
      // the Shields panel's text does not name the proxy
      assert.doesNotMatch(js, /through the proxy|Proxied page/);
      assert.match(js, /fetched through the relay/);
      const error = await readFile(
        join(out, `er.${runtime.stamp}.html`),
        "utf8",
      );
      assert.ok(error.includes(names.error));
      assert.doesNotMatch(error, /stompError|STomp/);
      const frame = await readFile(join(out, `sy.${runtime.stamp}.js`), "utf8");
      assert.ok(frame.includes(runtime.assets.serviceWorker));
      // pm/main.js names the files it loads itself from STOMP_ASSETS
      assert.match(frame, /window\.STOMP_ASSETS=/);
      assert.ok(frame.includes(names.access));
      // the UI's carrier follows stomp-config.json's webTransport
      assert.match(
        frame,
        config.webTransport
          ? /webTransport:(?:!0|true)[,}]/
          : /webTransport:(?:!1|false)[,}]/,
      );
      assert.match(js, /webTransport:[A-Z_]+/);
      assert.match(js, /CFG\.webTransport/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "each UI patch must match, and every file the UI names must be served",
  { skip: !haveDemo && "vendor/powermouse is not checked out" },
  async () => {
    const mainJs = await readFile(new URL("pm/main.js", demo), "utf8");
    const indexHtml = await readFile(new URL("index.html", demo), "utf8");
    // what this UI has (its own omnibox, the Tor box, the installable app, the call mode)
    const features = await uiFeatures(fileURLToPath(demo));
    const table = patches({
      directory: "/vendor/rt/",
      ui: "/ui/",
      ...features,
      files: {
        "error.html": "er.x.html",
        "pm/main.css": "ma.x.css",
        "pm/main.js": "ma.x.js",
        "frame.js": "sy.x.js",
      },
      runtime: {
        transport: { epoxy: "ln.x.js", h3: "q3.x.js", libcurl: "cu.x.js" },
        page: { script: "ct.x.js", search: "sb.x.js" },
        assets: { serviceWorker: "sw.x.js", omnibox: "ob.x.js" },
      },
      names: { error: "$abcdef" },
      torDirectory: "/vendor/rs/",
      torFiles: { transport: "ky.x.js", shared: "kz.x.js", wasm: "kw.x.wasm" },
    });
    const js = applyPatches("pm/main.js", mainJs, table["pm/main.js"]);
    const html = applyPatches("index.html", indexHtml, table["index.html"]);
    const css = applyPatches(
      "pm/main.css",
      await readFile(new URL("pm/main.css", demo), "utf8"),
      table["pm/main.css"],
    );
    // the navigation bar's glyphs fade with its background on a theme switch
    assert.match(css, /\.navbtn \{[^}]*transition: color 0\.2s ease-in-out;/);
    if (features.connectionMenu) {
      // The same renamed identifiers appear in markup, JS lookups, and CSS.
      // The menu still opens, but never exposes the upstream Proxy label or
      // identifiers in a page whose served content must have neutral names.
      assert.match(html, /id="menuConnection"/);
      assert.match(html, /id="connectionSettingsStore"/);
      assert.match(html, /aria-label="Connection settings"/);
      assert.match(js, /<span>Connection<\/span>/);
      assert.match(js, /menuConnection/);
      assert.match(css, /\.connectionMenuRow/);
      for (const output of [html, js, css])
        assert.doesNotMatch(
          output,
          /menuProxy|proxySettings|proxyMenuRow|proxyMenuControl|<span>Proxy<\/span>/,
        );
      assert.deepEqual(
        visibleAttributes(html).filter((attribute) =>
          PAGE_WORDS.test(attribute),
        ),
        [],
      );
      assert.doesNotMatch(visibleText(html), PAGE_WORDS);
    }
    if (features.torClient) {
      // Tor mode: its own scope, the client's files under this build's names, the box offered
      // and the choice read
      assert.match(
        js,
        /const DIRECTORY = TOR_REQUESTED \? '\/vendor\/rs\/' : '\/vendor\/rt\/';/,
      );
      assert.ok(js.includes("`${proxyBase()}/ui/ky.x.js`"));
      assert.ok(js.includes("`${proxyBase()}/ui/kz.x.js`"));
      // Comments can cite the upstream folder, but the served JS must never
      // load it. preparePowerMouse removes comments through this transform.
      const servedJs = (
        await transform(js, {
          loader: "js",
          minifyWhitespace: true,
          minifySyntax: true,
          legalComments: "none",
        })
      ).code;
      assert.doesNotMatch(servedJs, /\/tor-client\//);
      assert.match(js, /const TOR_REQUESTED = PMProfile\.tor;/);
      assert.doesNotMatch(html, /id="torLabel" hidden/);
      if (features.profile)
        assert.match(
          applyPatches(
            "pm/profile.js",
            await readFile(new URL("pm/profile.js", demo), "utf8"),
            table["pm/profile.js"],
          ),
          /query\.has\('tor'\)/,
        );
    } else assert.match(js, /const DIRECTORY = '\/vendor\/rt\/';/);
    // an older UI's box for a server's Tor relay, which SystemYA has not: the choice is never
    // read and its box is not offered
    if (features.tor && !features.torClient) {
      if (features.profile) {
        // the choice is the profile's (pm/profile.js), which is never Tor's
        assert.match(js, /const TOR_REQUESTED = PMProfile\.tor;/);
        const profile = applyPatches(
          "pm/profile.js",
          await readFile(new URL("pm/profile.js", demo), "utf8"),
          table["pm/profile.js"],
        );
        assert.match(profile, /const tor = false;/);
        assert.doesNotMatch(profile, /query\.has\('tor'\)/);
      } else assert.match(js, /const TOR_REQUESTED = false && /);
      assert.match(html, /id="torLabel" hidden/);
    }
    // the copy is no installable app: no manifest link, no title bar color, no Install item
    assert.doesNotMatch(html, /manifest|theme-color|menuInstall|pmAppManifest/);
    // the opt-in call mode stays off; dialing as the default (623ea88) is left on
    if (features.dialing && !features.dialingDefault)
      assert.match(js, /const JUST_CALL = false;/);
    // SystemYA serves no offline.html: Download is hidden, names no file and no package
    if (features.offline) {
      assert.match(html, /id="offlineDownload" hidden/);
      assert.match(html, /href="#"\s+download="offline\.html"/);
      assert.doesNotMatch(html, /\/offline\.html|Save powerMouse/);
      // unless stomp-config.json names a file for it as `offline`
      const named = applyPatches(
        "index.html",
        indexHtml,
        patches({
          directory: "/vendor/rt/",
          ui: "/ui/",
          ...features,
          offlineFile: "https://example.test/offline.html?a=1&b=2",
          files: {
            "error.html": "er.x.html",
            "pm/main.css": "ma.x.css",
            "pm/main.js": "ma.x.js",
            "frame.js": "sy.x.js",
          },
          runtime: {
            transport: { epoxy: "ln.x.js", h3: "q3.x.js", libcurl: "cu.x.js" },
            page: { script: "ct.x.js", search: "sb.x.js" },
            assets: { serviceWorker: "sw.x.js", omnibox: "ob.x.js" },
          },
          names: { error: "$abcdef" },
          torDirectory: "/vendor/rs/",
          torFiles: {
            transport: "ky.x.js",
            shared: "kz.x.js",
            wasm: "kw.x.wasm",
          },
        })["index.html"],
      );
      assert.doesNotMatch(named, /id="offlineDownload" hidden/);
      assert.match(
        named,
        /href="https:\/\/example\.test\/offline\.html\?a=1&amp;b=2"/,
      );
    }
    assert.throws(
      () => applyPatches("pm/main.js", "no match here", table["pm/main.js"]),
      /expected .* found it 0 times/,
    );
    const missing = missingReferences(
      [
        [
          "ix.html",
          '<img src="/ui/icons/a.png"><script src="/vendor/rt/ct.x.js"></script><link href="/pm/x.css">',
        ],
      ],
      new Set(["/vendor/rt/ct.x.js"]),
      { ui: "/ui/", directory: "/vendor/rt/" },
    );
    assert.deepEqual(missing, [
      "ix.html: /ui/icons/a.png",
      "ix.html: /pm/x.css",
    ]);
  },
);

test("the /app/ fragment never holds a readable address", () => {
  const url = "https://example.com/a?q=secret words#e";
  const hash = proxyHash(url);
  assert.match(hash, /^#[\w-]+$/);
  assert.doesNotMatch(decodeURIComponent(hash), /example|secret|https/i);
  assert.deepEqual(readProxyHash(hash), {
    kind: "url",
    url: "https://example.com/a?q=secret%20words#e",
  });
  const frame = frameHash("/cdn/game/?x=1");
  assert.doesNotMatch(frame, /cdn|game/);
  assert.deepEqual(readProxyHash(frame), {
    kind: "frame",
    path: "/cdn/game/?x=1",
  });
  assert.throws(() => frameHash("//evil.example/"));
  assert.equal(
    decodeTarget(proxyHash("https://a.b/é").slice(1)),
    "https://a.b/%C3%A9",
  );
  // the UI's own sealed route passes through
  assert.deepEqual(readProxyHash("#html/3tnVzsDgBy6c9BOsxKHHGIkMmAI"), {
    kind: "route",
    hash: "#html/3tnVzsDgBy6c9BOsxKHHGIkMmAI",
  });
  // a plain address typed by hand opens; a plain path, a script URL or noise does not
  assert.deepEqual(readProxyHash("#https%3A%2F%2Fgithub.com%2F"), {
    kind: "url",
    url: "https://github.com/",
  });
  for (const hash of ["", "#/etc/passwd", "#javascript:alert(1)", "#zz"])
    assert.notEqual(readProxyHash(hash).kind, "url", hash);
});

test("the browser page is /app/, linked from every navbar under an obfuscated label", async () => {
  assert.ok(existsSync(new URL("src/pages/app/index.astro", root)));
  assert.ok(!existsSync(new URL("src/pages/proxy", root)));
  const page = await source("src/pages/app/index.astro");
  assert.match(
    page,
    /<SystemYALayout page="app" title="SystemYA" fullscreen \/>/,
  );
  for (const name of ["index", "theatre", "support", "contact", "privacy"]) {
    const html = await source(`src/systemya/snapshots/${name}.html`);
    assert.match(
      html,
      /<a class="entry text" href="\/app\/"><span><s class="q">/,
    );
    assert.doesNotMatch(html, /href="\/proxy\/|<span>Proxy<\/span>/);
  }
  const interactions = await source("src/systemya/interactions.ts");
  assert.match(interactions, /openProxy\(targetUrl\(input\.value\)\)/);
  // the page's address comes from the route book; /app/ is an old path that leads to it
  assert.match(await source("src/systemya/routes.ts"), /app: \["\/app\/"/);
  const proxy = await source("src/systemya/proxy.ts");
  assert.match(proxy, /export const APP_PATH = routeHref\("app"\);/);
  assert.match(proxy, /document\.addEventListener\("click", proxyLink\)/);
  assert.match(proxy, /export function openProxy\(/);
  assert.match(proxy, /export function openFrame\(/);
  const stomp = await source("src/systemya/stomp.ts");
  assert.match(stomp, /export function bootStomp\(/);
  assert.match(
    stomp,
    /new URL\(`\$\{DIRECTORY\}\$\{build\.controller\}`, location\.href\)/,
  );
  assert.doesNotMatch(
    await source("src/layouts/SystemYALayout.astro"),
    /systemya-service/,
  );
});

test("CI checks out the submodule, pinned shallow", async () => {
  const modules = await source(".gitmodules");
  assert.match(modules, /path = vendor\/powermouse/);
  assert.match(
    modules,
    /url = https:\/\/github\.com\/Fracital\/powerMouse\.git/,
  );
  assert.match(modules, /shallow = true/);
  for (const workflow of ["ci.yml", "deploy.yml"])
    assert.match(
      await source(`.github/workflows/${workflow}`),
      /actions\/checkout@v\d+\n\s+with:\n\s+submodules: true/,
    );
  const pkg = JSON.parse(await source("package.json"));
  // a published nightly, or, until that nightly exists, the same commit of the
  // powerMouse repository (its prepack build is what prepare:stomp copies)
  assert.match(
    pkg.dependencies["@sysce/stomp"],
    /^(?:\d+\.\d+\.\d+-nightly\.\d+\.g[0-9a-f]+|github:Fracital\/powerMouse#[0-9a-f]{40})$/,
  );
  // the runtime's folders are minted per build under this root (prepare-stomp.mjs)
  assert.equal(config.runtimeRoot, "/vendor/");
  assert.ok(!("directory" in config) && !("torDirectory" in config));
  assert.equal(config.ui, "/ui/");
  assert.equal(config.wisp, "wss://holywisp.fracit.al/");
  // the session is found by the relay's /webtransport.json, the WebSocket kept as the fallback
  assert.equal(typeof config.webTransport, "boolean");
  assert.equal(config.webTransport, true);
  assert.match(
    await source("src/systemya/stomp.ts"),
    /const WEB_TRANSPORT = config\.webTransport;[\s\S]*webTransport: WEB_TRANSPORT,/,
  );
});

test("the neutral-name check catches package names, /proxy/ and plain words", async () => {
  const dir = await mkdtemp(join(tmpdir(), "systemya-dist-"));
  try {
    await mkdir(join(dir, "app"), { recursive: true });
    await mkdir(join(dir, "ui"), { recursive: true });
    await mkdir(join(dir, "proxy"), { recursive: true });
    await writeFile(
      join(dir, "app/index.html"),
      "<title>SystemYA</title><main></main>",
    );
    await writeFile(
      join(dir, "ui/ix.1.html"),
      '<title>SystemYA</title><a id="x" title="Stomp">powerMouse</a>',
    );
    await writeFile(join(dir, "ui/epoxy.js"), "");
    await mkdir(join(dir, "_astro"), { recursive: true });
    await writeFile(
      join(
        dir,
        "_astro/SystemYALayout.astro_astro_type_script_index_0_lang.BrnjGNXY.js",
      ),
      "",
    );
    await writeFile(join(dir, "_astro/Layout.pYxChOUG.css"), "");
    await writeFile(join(dir, "_astro/C-lHTSFU.js"), "");
    await writeFile(
      join(dir, "index.html"),
      '<a href="/proxy/"><span>Proxy</span></a>',
    );
    const problems = checkNeutralDist(dir).join("\n");
    assert.match(problems, /named after it: ui\/epoxy\.js/);
    assert.match(problems, /not named by hash: _astro\/SystemYALayout\.astro/);
    assert.match(problems, /not named by hash: _astro\/Layout\.pYxChOUG\.css/);
    assert.doesNotMatch(problems, /C-lHTSFU/);
    assert.match(problems, /proxy\/ is built/);
    assert.match(problems, /ui\/ix\.1\.html says powerMouse/);
    assert.match(problems, /title="Stomp"/);
    assert.match(problems, /index\.html links to \/proxy\//);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test(
  "a built dist/ is neutral",
  {
    skip:
      !existsSync(new URL("dist/app/index.html", root)) && "no build in dist/",
  },
  () => {
    assert.deepEqual(checkNeutralDist(new URL("dist", root).pathname), []);
  },
);
