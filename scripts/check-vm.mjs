import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  STATEMENTS,
  builtLibraryFiles,
  statementPath,
} from "./rewriter-library.mjs";

/**
 * Which served scripts estrogen compiled to its bytecode VM, read from the JSON report of the run
 * that protected the tree (`--report`, which scripts/protect-dist.mjs keeps at REPORT, outside
 * dist/ so it is never served). A script counts as VM when the report says `vm`, `vm-shared`
 * (imports the shared runtime) or `vm-classic` (a classic script whose page globals, the UI's ep
 * and ma, are declared natively around its VM). The shared runtime is the one served script
 * estrogen added, so the report does not list it: it must be the file every `vm-shared` chunk
 * imports.
 *
 * STomp's runtime is the exception: every script in its two folders (stomp-build.json directory
 * and torDirectory: the inject bundles, the service worker, the workers, the rewriter library,
 * the controller and the transports) takes estrogen's literal pool and name passes instead, and
 * must not be in the VM. A proxied page's own code runs through the inject's hooks on nearly every
 * property access, and through the VM each hook was a bytecode interpreter's loop: a Google
 * search (its /sorry/ reCAPTCHA page) held the host tab's main thread for 31 s in Brave 158
 * (2026-11-30). powerMouse's protected demo keeps its runtime out of the VM the same way
 * (scripts/build-demo-site.mjs). The rewriter library's files (scripts/rewriter-library.mjs) must be joined
 * from statements the report lists as literal-pool files. Any other served script the report
 * does not list, or lists as anything but VM, fails.
 */

/** STomp's runtime folders under dist/ (relative, no slashes at the ends) for `build`. */
export function runtimeFolders(build) {
  return [build?.directory, build?.torDirectory]
    .filter(Boolean)
    .map((folder) => folder.replace(/^\/|\/$/g, ""));
}

/** This build's runtime folders, from src/systemya/stomp-build.json. */
export function builtRuntimeFolders() {
  const manifest = resolve("src/systemya/stomp-build.json");
  if (!existsSync(manifest)) return [];
  return runtimeFolders(JSON.parse(readFileSync(manifest, "utf8")));
}

/** whether the report says estrogen kept `file` out of the VM with its literal pool, by a --no-vm-glob */
const literalPool = (file) =>
  file?.kind === "js" &&
  file.status === "obfuscated" &&
  file.protection === "literals" &&
  file.fallback === "no_vm_globs";

const describe = (file) =>
  file
    ? `${file.status}, ${file.protection}${file.fallback ? `: ${file.fallback}` : ""}`
    : "not in estrogen's report";

export const REPORT = resolve(
  "node_modules/.cache/systemya-protect/report.json",
);

const VM = new Set(["vm", "vm-shared", "vm-classic"]);

export function loadReport(path = REPORT) {
  if (!existsSync(path))
    throw new Error(
      `No estrogen report at ${path}; run scripts/protect-dist.mjs`,
    );
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * `outside`: STomp's runtime folders (runtimeFolders), whose scripts must each be a literal-pool
 * file that a --no-vm-glob kept out of the VM; one in the VM is a problem (`inVM`).
 * `library`: the rewriter library files (scripts/rewriter-library.mjs), whose statements estrogen
 * protected as files of their own and which were joined again: each counts as protected when the
 * report lists every one of its statements as such a literal-pool file. The report does not list
 * the library file itself.
 */
export function vmInventory(dir, report, { library = [], outside = [] } = {}) {
  const root = resolve(dir);
  const result = {
    scripts: 0,
    vm: [],
    classicShell: [],
    runtime: [],
    library: [],
    outside: [],
    inVM: [],
    fallback: [],
    unprotected: [],
    problems: [],
  };
  if (report.version !== 1)
    result.problems.push(
      `estrogen report version ${report.version}, expected 1`,
    );
  if (!report.roots?.some((r) => resolve(r) === root))
    result.problems.push(
      `the estrogen report is for ${report.roots}, not ${root}`,
    );
  const listed = new Map(
    (report.files ?? []).map((file) => [
      relative(root, resolve(file.path)),
      file,
    ]),
  );
  const unlisted = [];
  const libraries = new Set(library);
  for (const name of readdirSync(root, { recursive: true })) {
    const path = String(name);
    if (!path.endsWith(".js")) continue;
    result.scripts++;
    if (libraries.has(path)) {
      const bad = STATEMENTS.map((_, index) => statementPath(path, index))
        .map((statement) => [statement, listed.get(statement)])
        .filter(([, file]) => !literalPool(file));
      if (bad.length)
        for (const [statement, file] of bad)
          result.unprotected.push(
            `${path}: statement ${statement} (${describe(file)})`,
          );
      else result.library.push(path);
      continue;
    }
    const file = listed.get(path);
    if (outside.some((folder) => path.startsWith(`${folder}/`))) {
      if (literalPool(file)) result.outside.push(path);
      else if (file?.status === "obfuscated" && VM.has(file.protection))
        result.inVM.push(path);
      else result.unprotected.push(`${path} (${describe(file)})`);
      continue;
    }
    if (!file) unlisted.push(path);
    else if (file.kind !== "js" || file.status !== "obfuscated")
      result.unprotected.push(
        `${path} (${file.status}${file.skip ? `: ${file.skip}` : ""})`,
      );
    else if (!VM.has(file.protection))
      result.fallback.push(
        `${path} (${file.protection}${file.fallback ? `: ${file.fallback}` : ""})`,
      );
    else {
      result.vm.push(path);
      if (file.protection === "vm-classic") result.classicShell.push(path);
    }
  }
  const shared = result.vm.filter(
    (path) => listed.get(path).protection === "vm-shared",
  );
  for (const path of unlisted) {
    const name = basename(path);
    if (
      shared.length &&
      shared.every((chunk) =>
        readFileSync(join(root, chunk), "latin1").includes(name),
      )
    )
      result.runtime.push(path);
    else result.unprotected.push(`${path} (not in estrogen's report)`);
  }
  return result;
}

/** Problems with an inventory: every served script in the VM but STomp's runtime, which is
 * outside it, and one shared runtime. */
export function vmProblems(inventory) {
  const problems = [...inventory.problems];
  for (const path of inventory.unprotected)
    problems.push(`not protected: ${path}`);
  for (const path of inventory.fallback) problems.push(`not VM: ${path}`);
  for (const path of inventory.inVM ?? [])
    problems.push(`STomp's runtime in the VM: ${path}`);
  if (inventory.runtime.length !== 1)
    problems.push(
      `expected one shared VM runtime, found ${inventory.runtime.length}: ${inventory.runtime}`,
    );
  return problems;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const dir = resolve(process.argv[2] ?? "dist");
  const report = loadReport(
    process.argv[3] ? resolve(process.argv[3]) : REPORT,
  );
  const inventory = vmInventory(dir, report, {
    library: builtLibraryFiles(dir),
    outside: builtRuntimeFolders(),
  });
  console.log(JSON.stringify(inventory, null, 2));
  const problems = vmProblems(inventory);
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exit(1);
}
