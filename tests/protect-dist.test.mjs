import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runtimeFolders,
  vmInventory,
  vmProblems,
} from "../scripts/check-vm.mjs";
import {
  protectedFiles,
  recordProtected,
  reportProblems,
} from "../scripts/protect-dist.mjs";

function tree(files) {
  const dir = mkdtempSync(join(tmpdir(), "protect-dist-"));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

const entry = (dir, path, protection, extra = {}) => ({
  path: join(dir, path),
  kind: "js",
  status: "obfuscated",
  protection,
  fallback: null,
  skip: null,
  ...extra,
});

test("the VM inventory reads estrogen's report and finds the shared runtime", () => {
  const dir = tree({
    "a1b2c3d4e5f60718.js": "export const V=1;",
    "_astro/page.js": 'import{V as $x}from"../a1b2c3d4e5f60718.js";',
    "ui/ma.js": "var x;",
    "ui/old.js": "1",
    "ui/pool.js": "2",
    "stray.js": "3",
  });
  try {
    const report = {
      version: 1,
      roots: [dir],
      files: [
        entry(dir, "_astro/page.js", "vm-shared"),
        entry(dir, "ui/ma.js", "vm-classic"),
        entry(dir, "ui/old.js", null, { status: "unchanged" }),
        entry(dir, "ui/pool.js", "literals", { fallback: "decorated class" }),
      ],
    };
    const inventory = vmInventory(dir, report);
    assert.equal(inventory.scripts, 6);
    assert.deepEqual(inventory.runtime, ["a1b2c3d4e5f60718.js"]);
    assert.deepEqual(inventory.vm.sort(), ["_astro/page.js", "ui/ma.js"]);
    assert.deepEqual(inventory.classicShell, ["ui/ma.js"]);
    const problems = vmProblems(inventory).join("\n");
    assert.match(problems, /not protected: ui\/old\.js \(unchanged\)/);
    assert.match(
      problems,
      /not VM: ui\/pool\.js \(literals: decorated class\)/,
    );
    assert.match(
      problems,
      /not protected: stray\.js \(not in estrogen's report\)/,
    );
    assert.deepEqual(
      vmProblems(vmInventory(dir, { ...report, roots: ["/elsewhere"] })).filter(
        (p) => p.startsWith("the estrogen report is for"),
      ).length,
      1,
    );
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("STomp's runtime folders stay out of the VM, and the rest stays in it", () => {
  const dir = tree({
    "a1b2c3d4e5f60718.js": "export const V=1;",
    "_astro/page.js": 'import{V as $x}from"../a1b2c3d4e5f60718.js";',
    "ui/ma.js": "var x;",
    "vendor/0a1b2c3d/dc.1234abcd.js": "1",
    "vendor/0a1b2c3d/sw.1234abcd.js": "2",
    "vendor/4e5f6a7b/dc.1234abcd.js": "3",
    "vendor/pl/player.js": "4",
  });
  const literal = (path) =>
    entry(dir, path, "literals", { fallback: "no_vm_globs" });
  try {
    const outside = runtimeFolders({
      directory: "/vendor/0a1b2c3d/",
      torDirectory: "/vendor/4e5f6a7b/",
    });
    assert.deepEqual(outside, ["vendor/0a1b2c3d", "vendor/4e5f6a7b"]);
    const report = {
      version: 1,
      roots: [dir],
      files: [
        entry(dir, "_astro/page.js", "vm-shared"),
        entry(dir, "ui/ma.js", "vm-classic"),
        literal("vendor/0a1b2c3d/dc.1234abcd.js"),
        literal("vendor/0a1b2c3d/sw.1234abcd.js"),
        literal("vendor/4e5f6a7b/dc.1234abcd.js"),
        entry(dir, "vendor/pl/player.js", "vm-classic"),
      ],
    };
    const inventory = vmInventory(dir, report, { outside });
    assert.deepEqual(inventory.outside.sort(), [
      "vendor/0a1b2c3d/dc.1234abcd.js",
      "vendor/0a1b2c3d/sw.1234abcd.js",
      "vendor/4e5f6a7b/dc.1234abcd.js",
    ]);
    assert.deepEqual(vmProblems(inventory), []);
    // the inject back in the VM is the stall this rule prevents
    const inVM = {
      ...report,
      files: report.files.map((file) =>
        file.path.endsWith("4e5f6a7b/dc.1234abcd.js")
          ? entry(dir, "vendor/4e5f6a7b/dc.1234abcd.js", "vm-classic")
          : file,
      ),
    };
    assert.match(
      vmProblems(vmInventory(dir, inVM, { outside })).join("\n"),
      /STomp's runtime in the VM: vendor\/4e5f6a7b\/dc\.1234abcd\.js/,
    );
    // a script of SystemYA's own outside the VM still fails
    const ownOutside = {
      ...report,
      files: report.files.map((file) =>
        file.path.endsWith("ui/ma.js") ? literal("ui/ma.js") : file,
      ),
    };
    assert.match(
      vmProblems(vmInventory(dir, ownOutside, { outside })).join("\n"),
      /not VM: ui\/ma\.js \(literals: no_vm_globs\)/,
    );
    // without the folders, the runtime outside the VM fails as any script would
    assert.equal(vmInventory(dir, report).fallback.length, 3);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("a tree estrogen already wrote is recognized by its hashes, a fresh one is not", () => {
  const dir = tree({
    "index.html": "<p>fresh</p>",
    "a.js": "1",
    "logo.png": "png",
  });
  const stamp = join(dir, "..", `${dir.split("/").pop()}-stamp.json`);
  try {
    assert.deepEqual(protectedFiles(dir, stamp), []);
    writeFileSync(join(dir, "index.html"), "<p>protected</p>");
    writeFileSync(join(dir, "a.js"), "protected();");
    writeFileSync(join(dir, "rt.js"), "export const V=1;");
    recordProtected(
      dir,
      {
        files: [
          entry(dir, "a.js", "vm"),
          { ...entry(dir, "index.html", "markup"), kind: "html" },
          { ...entry(dir, "logo.png", null), kind: "other", status: "skipped" },
        ],
      },
      ["rt.js"],
      stamp,
    );
    assert.deepEqual(protectedFiles(dir, stamp).sort(), [
      "a.js",
      "index.html",
      "rt.js",
    ]);
    // a new build into the same folder
    writeFileSync(join(dir, "index.html"), "<p>fresh</p>");
    writeFileSync(join(dir, "a.js"), "1");
    rmSync(join(dir, "rt.js"));
    assert.deepEqual(protectedFiles(dir, stamp), []);
  } finally {
    rmSync(dir, { recursive: true });
    rmSync(stamp, { force: true });
  }
});

test("estrogen's canaries, gates and unchanged files are build failures", () => {
  assert.deepEqual(
    reportProblems({ files: [], gates: [], error: null }, 0, ""),
    [],
  );
  const canary = reportProblems(
    {
      files: [],
      gates: [],
      error: {
        kind: "canary",
        message: "canary still present",
        canaries: [
          { path: "dist/a.js", canary: "StompController", form: "base64" },
        ],
      },
    },
    3,
    "",
  );
  assert.equal(canary.length, 2);
  assert.match(canary[1], /dist\/a\.js: "StompController" \(base64\)/);
  const gates = reportProblems(
    {
      files: [{ path: "dist/b.svg", status: "unchanged" }],
      gates: [
        {
          message: "--require-vm: 1 JS file(s) are not VM chunks",
          paths: ["dist/b.js"],
        },
      ],
      error: null,
    },
    4,
    "",
  );
  assert.deepEqual(gates, [
    "--require-vm: 1 JS file(s) are not VM chunks: dist/b.js",
    "estrogen left a file unprotected: dist/b.svg",
  ]);
  assert.match(
    reportProblems(null, 1, "bad config\n")[0],
    /exited 1 without a report:\nbad config/,
  );
});
