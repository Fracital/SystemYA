import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  base64Forms,
  canaryForms,
  loadCanaries,
  scanDist,
} from "../scripts/check-leaks.mjs";
import { usable } from "../scripts/make-canaries.mjs";

const canary = { value: "$stomp$planted.canary", reason: "test" };

function tree(files) {
  const dir = mkdtempSync(join(tmpdir(), "leak-gate-"));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

test("the gate finds a canary in plain, base64 and URL-encoded form", () => {
  const bytes = Buffer.from(canary.value);
  // base64 at each alignment, inside a longer encoded run
  const encoded = [0, 1, 2].map((k) =>
    Buffer.concat([
      Buffer.from("xyz".slice(0, k)),
      bytes,
      Buffer.from("tail"),
    ]).toString("base64"),
  );
  const dir = tree({
    "sw.js": `const a="${canary.value}";`,
    "ui/b64.js": encoded.map((e) => `atob("${e}")`).join(";"),
    "ui/b64url.js": `"${encoded[1].replace(/\+/g, "-").replace(/\//g, "_")}"`,
    "app/index.html": `<a href="/x?q=${encodeURIComponent(canary.value)}">x</a>`,
    "vendor/rt/pc.js": `"${[...bytes].map((b) => `%${b.toString(16)}`).join("")}"`,
    "vendor/rt/core.wasm": Buffer.concat([
      Buffer.from([0, 0x61, 0x73, 0x6d]),
      bytes,
    ]),
    "vendor/rt/data.dat.gz": gzipSync(Buffer.from(`rule ${canary.value}`)),
    "ui/partial.html": `<a href="/q?x=${canary.value.replace(/\$/g, "%24").replace(/\./g, "%2e")}">x</a>`,
    "clean.js": "const fine = 1;",
  });
  try {
    const { files, leaks } = scanDist(dir, [canary]);
    assert.equal(files, 9);
    const found = new Set(leaks.map((l) => `${l.file} ${l.encoding}`));
    for (const expected of [
      "sw.js plain",
      "ui/b64.js base64",
      "ui/b64url.js base64",
      "app/index.html URL-encoded",
      "vendor/rt/pc.js URL-encoded",
      "vendor/rt/core.wasm plain",
      "vendor/rt/data.dat.gz (unpacked) plain",
      "ui/partial.html (%XX decoded) plain",
    ])
      assert.ok(found.has(expected), `missed ${expected}: ${[...found]}`);
    assert.equal(
      leaks.filter((l) => l.file === "ui/b64.js").length,
      3,
      "one hit per base64 alignment",
    );
    assert.ok(!leaks.some((l) => l.file === "clean.js"));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("a tree without the canary passes", () => {
  const dir = tree({ "index.html": "<title>SystemYA</title>", "a.js": "1" });
  try {
    assert.deepEqual(scanDist(dir, [canary]).leaks, []);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("base64 fragments are the characters the canary alone decides", () => {
  const value = Buffer.from("StompController");
  const forms = base64Forms(value);
  for (const k of [0, 1, 2])
    for (const tail of ["", "x", "yz", "\u00ff\u0000"]) {
      const text = Buffer.concat([
        Buffer.from("\u0001\u00fe".slice(0, k), "latin1"),
        value,
        Buffer.from(tail, "latin1"),
      ]).toString("base64");
      assert.ok(
        forms.some((f) => text.includes(f)),
        `alignment ${k}: ${text}`,
      );
    }
  assert.ok(
    canaryForms("a b:c$d").some(
      ([form, encoding]) =>
        encoding === "URL-encoded" && form === "a%20b%3Ac%24d",
    ),
  );
});

test("every canary in canaries.json is long enough to scan without chance hits", () => {
  const canaries = loadCanaries("canaries.json");
  assert.ok(canaries.length > 100);
  for (const { value } of canaries) assert.ok(usable(value), value);
  for (const name of [
    "StompController",
    "holywisp.fracit.al",
    "wss://holywisp.fracit.al/",
    "@sysce/stomp",
    "__uv$config",
    "BareMuxConnection",
    "systemya.fracit.al",
  ])
    assert.ok(
      canaries.some((c) => c.value === name),
      name,
    );
});
