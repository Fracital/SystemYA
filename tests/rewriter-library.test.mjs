import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vmInventory, vmProblems } from "../scripts/check-vm.mjs";
import {
  STATEMENTS,
  joinLibrary,
  libraryFiles,
  libraryProblems,
  poolInside,
  splitLibrary,
  statementPath,
} from "../scripts/rewriter-library.mjs";

// The package's file as powerMouse build.js writes it: four statements, each after a line break.
const PACKAGE_FILE = [
  'globalThis.__stompRewriterLight=function(__stompRealm,__stompLibApi){\n"use strict";return {light:"light"};};',
  'globalThis.__stompDeferred=function(__stompShared,__stompPart){"use strict";var __stompParts={};switch(__stompPart){\ncase "a":{__stompParts.made=1;}break;\n}return __stompParts.made;};',
  'globalThis.__stompPasskeys=function(__stompShared){"use strict";return 2;};',
  'globalThis.__stompActivation=function(__stompShared){"use strict";return 3;};',
].join("\n");

// What estrogen writes for a statement: its string pool first, then the bare assignment.
const pooled = (name, params, body) =>
  `var $Pq1=(function(){var P=["x"];return function(i){return P[i]}})();${name}=function(${params}){"use strict";${body}};`;

function tree() {
  const dir = mkdtempSync(join(tmpdir(), "rewriter-library-"));
  mkdirSync(join(dir, "vendor/0a1b2c3d"), { recursive: true });
  mkdirSync(join(dir, "vendor/4e5f6a7b"), { recursive: true });
  for (const folder of ["0a1b2c3d", "4e5f6a7b"])
    writeFileSync(join(dir, `vendor/${folder}/rl.1234abcd.js`), PACKAGE_FILE);
  return dir;
}

const build = {
  directory: "/vendor/0a1b2c3d/",
  torDirectory: "/vendor/4e5f6a7b/",
  assets: { rewriterLib: "rl.1234abcd.js" },
};

test("the library files are the rewriterLib asset in both runtime folders", () => {
  const dir = tree();
  try {
    assert.deepEqual(libraryFiles(dir, build), [
      "vendor/0a1b2c3d/rl.1234abcd.js",
      "vendor/4e5f6a7b/rl.1234abcd.js",
    ]);
    assert.deepEqual(libraryFiles(dir, { ...build, assets: {} }), []);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("the package's file reads back as the runtime reads it", () => {
  assert.deepEqual(libraryProblems(PACKAGE_FILE), []);
});

test("a library compiled to the VM is refused", () => {
  // estrogen's VM output: one line, functions that read back as native code
  const vm =
    "(()=>{const $AJHL=(function(){return 1})();globalThis.__abcdeRewriterLight=function(){};})();";
  assert.match(
    libraryProblems(vm).join("\n"),
    /does not start with the light library's assignment/,
  );
  const native = [
    "__abcdeRewriterLight=function(){};",
    "__abcdeDeferred=function () { [native code] };",
    "__abcdePasskeys=function(){};",
    "__abcdeActivation=function(){};",
  ].join("\n");
  assert.match(
    libraryProblems(native).join("\n"),
    /__abcdeDeferred's statement does not evaluate/,
  );
  const missing = [
    "__abcdeRewriterLight=function(){};",
    "__abcdePasskeys=function(){};",
    "__abcdeActivation=function(){};",
  ].join("\n");
  assert.deepEqual(libraryProblems(missing), [
    "rewriterLib has no line that assigns __abcdeDeferred",
  ]);
});

test("a protected statement's pool goes inside its function, after its directives", () => {
  const text = poolInside(pooled("__abcdeDeferred", "e,t", "return e"));
  assert.equal(
    text,
    '__abcdeDeferred=function(e,t){"use strict";;var $Pq1=(function(){var P=["x"];return function(i){return P[i]}})();return e};',
  );
  assert.equal(poolInside("__a=function(){};"), "__a=function(){};");
  assert.throws(
    () => poolInside("var a=1;var b=2;__a=function(){};"),
    /more before its assignment than a pool/,
  );
  assert.throws(() => poolInside("__a=1;"), /does not end with its assignment/);
  assert.throws(() => poolInside("__a=function("), /does not parse/);
});

test("non-ASCII text in the pool or the function does not shift the cut", () => {
  // UTF-8 offsets would land 2 to 3 bytes past each of these characters
  const code =
    'var $Pq1=(function(){var P=["héllo 😀 日本"];return function(i){return P[i]}})();__abcdeDeferred=function(e){"use strict";"other";return "ü→"+e};';
  assert.equal(
    poolInside(code),
    '__abcdeDeferred=function(e){"use strict";"other";;var $Pq1=(function(){var P=["héllo 😀 日本"];return function(i){return P[i]}})();return "ü→"+e};',
  );
});

test("a library is split into bare statements and joined again one per line", () => {
  const dir = tree();
  const path = "vendor/0a1b2c3d/rl.1234abcd.js";
  try {
    const statements = splitLibrary(dir, path);
    assert.deepEqual(
      statements,
      STATEMENTS.map((_, index) => statementPath(path, index)),
    );
    assert.equal(existsSync(join(dir, path)), false);
    assert.ok(
      readFileSync(join(dir, statements[1]), "utf8").startsWith(
        "__stompDeferred=function(",
      ),
    );
    // what estrogen leaves of each: a pool and the renamed bare assignment
    const renamed = [
      ["__abcdeRewriterLight", "e,t", 'return {light:"light"}'],
      ["__abcdeDeferred", "e,t", "return 1"],
      ["__abcdePasskeys", "e", "return 2"],
      ["__abcdeActivation", "e", "return 3"],
    ];
    renamed.forEach(([name, params, body], index) =>
      writeFileSync(join(dir, statements[index]), pooled(name, params, body)),
    );
    joinLibrary(dir, path);
    for (const statement of statements)
      assert.equal(existsSync(join(dir, statement)), false);
    const joined = readFileSync(join(dir, path), "utf8");
    assert.equal(joined.split("\n").length, 4);
    assert.deepEqual(libraryProblems(joined, path), []);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("the VM inventory takes a library only when each statement was a literal-pool file", () => {
  const dir = tree();
  const library = libraryFiles(dir, build);
  const statementEntry = (path, extra = {}) => ({
    path: join(dir, path),
    kind: "js",
    status: "obfuscated",
    protection: "literals",
    fallback: "no_vm_globs",
    skip: null,
    ...extra,
  });
  try {
    const report = {
      version: 1,
      roots: [dir],
      files: library.flatMap((path) =>
        STATEMENTS.map((_, index) =>
          statementEntry(statementPath(path, index)),
        ),
      ),
    };
    const inventory = vmInventory(dir, report, { library });
    assert.deepEqual(inventory.library, library);
    assert.deepEqual(inventory.unprotected, []);
    assert.deepEqual(inventory.fallback, []);
    // without the library list the files are scripts estrogen's report does not name
    assert.equal(vmInventory(dir, report).unprotected.length, 2);
    const vmStatement = {
      ...report,
      files: report.files.map((file, index) =>
        index === 1
          ? { ...file, protection: "vm-classic", fallback: null }
          : file,
      ),
    };
    assert.match(
      vmProblems(vmInventory(dir, vmStatement, { library })).join("\n"),
      /not protected: vendor\/0a1b2c3d\/rl\.1234abcd\.js: statement vendor\/0a1b2c3d\/rl\.1234abcd\.statement1\.js \(obfuscated, vm-classic\)/,
    );
    const gone = { ...report, files: report.files.slice(1) };
    assert.match(
      vmProblems(vmInventory(dir, gone, { library })).join("\n"),
      /statement0\.js \(not in estrogen's report\)/,
    );
  } finally {
    rmSync(dir, { recursive: true });
  }
});
