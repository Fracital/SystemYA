import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkNeutralDist } from "./check-neutral-dist.mjs";
import { loadCanaries, scanDist, summarize } from "./check-leaks.mjs";
import {
  REPORT,
  builtRuntimeFolders,
  loadReport,
  vmInventory,
  vmProblems,
} from "./check-vm.mjs";
import {
  builtLibraryFiles,
  joinLibrary,
  libraryProblems,
  splitLibrary,
} from "./rewriter-library.mjs";

/**
 * The last step of `npm run build`: protects dist/ in place with estrogen (@sysce/estrogen,
 * estrogen.toml), then runs the leak gate. The build fails if estrogen finds a canary or leaves a
 * file unprotected, if any served script outside STomp's runtime folders is outside the VM by its
 * JSON report, or any script inside them is in it (scripts/check-vm.mjs says why; the rewriter
 * library is protected a statement at a time and must read back as the runtime reads it,
 * scripts/rewriter-library.mjs), if any canary in canaries.json is in a served file
 * (scripts/check-leaks.mjs), or if the output is no longer neutral.
 *
 * estrogen writes no header (`--marker ""`), so its output carries nothing that names it, and
 * nothing in dist/ tells a protected tree from a fresh one. estrogen rewrites a tree once, so the
 * hashes of every file it wrote are kept in STAMP, outside dist/: a tree that still holds one of
 * them is refused, and a fresh astro build has none.
 */

export const STAMP = resolve(
  "node_modules/.cache/systemya-protect/protected.json",
);

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function hashes(dir, paths) {
  return paths.map((path) => sha256(readFileSync(join(dir, path))));
}

/** The files in `dir` that a recorded estrogen run wrote. */
export function protectedFiles(dir, stamp = STAMP) {
  if (!existsSync(stamp)) return [];
  const recorded = new Set(JSON.parse(readFileSync(stamp, "utf8"))[dir] ?? []);
  if (!recorded.size) return [];
  const found = [];
  for (const name of readdirSync(dir, { recursive: true })) {
    const path = join(dir, String(name));
    let bytes;
    try {
      bytes = readFileSync(path);
    } catch (error) {
      if (error.code === "EISDIR") continue;
      throw error;
    }
    if (recorded.has(sha256(bytes))) found.push(String(name));
  }
  return found;
}

/** Records the files a run wrote: those its report lists as obfuscated, and the files it added.
 * A file the report lists that is gone (a rewriter library statement, joined into its library
 * again, which `added` holds) is not recorded. */
export function recordProtected(dir, report, added, stamp = STAMP) {
  const written = (report.files ?? [])
    .filter((file) => file.status === "obfuscated")
    .map((file) => relative(dir, resolve(file.path)))
    .filter((path) => existsSync(join(dir, path)));
  const all = existsSync(stamp) ? JSON.parse(readFileSync(stamp, "utf8")) : {};
  all[dir] = hashes(dir, [...written, ...added]);
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, `${JSON.stringify(all)}\n`);
}

/** What a run's report and exit say went wrong. */
export function reportProblems(report, status, stderr) {
  if (!report)
    return [`estrogen exited ${status} without a report:\n${stderr.trim()}`];
  const problems = [];
  if (report.error) {
    problems.push(
      `estrogen stopped (${report.error.kind}): ${report.error.message}`,
    );
    for (const { path, canary, form } of report.error.canaries ?? [])
      problems.push(
        `estrogen found a canary: ${path}: ${JSON.stringify(canary)} (${form})`,
      );
  }
  for (const gate of report.gates ?? [])
    problems.push(`${gate.message}: ${(gate.paths ?? []).join(", ")}`);
  for (const file of report.files ?? [])
    if (file.status === "unchanged")
      problems.push(`estrogen left a file unprotected: ${file.path}`);
  if (status !== 0 && !problems.length)
    problems.push(`estrogen exited ${status}:\n${stderr.trim()}`);
  return problems;
}

function protect(dir, canaryList, { library = [], outside = [] } = {}) {
  const bin = resolve("node_modules/.bin/estrogen");
  mkdirSync(dirname(REPORT), { recursive: true });
  // STomp's runtime folders and the rewriter library's statements go outside the VM
  // (scripts/check-vm.mjs, scripts/rewriter-library.mjs), so estrogen's own --require-vm cannot
  // hold: scripts/check-vm.mjs holds every other script to it.
  const statements = library.flatMap((path) => splitLibrary(dir, path));
  const outsideVM = [...outside.map((folder) => `${folder}/**`), ...statements];
  const run = (...args) => {
    const done = spawnSync(
      bin,
      [
        "-j",
        "4",
        "--config",
        "estrogen.toml",
        "--module-glob",
        "_astro/*.js",
        "--shared-runtime",
        "--no-function-source-warning",
        "--marker",
        "",
        ...outsideVM.flatMap((glob) => ["--no-vm-glob", glob]),
        "--report",
        REPORT,
        ...args,
        dir,
      ],
      { encoding: "utf8" },
    );
    if (done.error) throw done.error;
    const report = existsSync(REPORT) ? loadReport(REPORT) : null;
    return { status: done.status, report, stderr: done.stderr };
  };

  const failures = [];
  const before = new Set(scripts(dir));
  // The canary list makes estrogen check every file it writes (its markup pass also hides a
  // canary <title> or <meta>). On a canary it writes nothing, so the tree is protected again
  // without the list, and the leak gate below reports everything that leaks.
  let result = run("--canary", canaryList);
  failures.push(...reportProblems(result.report, result.status, result.stderr));
  if (result.report?.error?.kind === "canary") {
    result = run();
    failures.push(
      ...reportProblems(result.report, result.status, result.stderr),
    );
  }
  if (result.report?.summary) {
    for (const path of library) joinLibrary(dir, path);
    for (const path of library)
      failures.push(
        ...libraryProblems(readFileSync(join(dir, path), "utf8"), path),
      );
    const added = scripts(dir).filter((path) => !before.has(path));
    recordProtected(dir, result.report, added);
    console.log(
      `estrogen ${result.report.estrogen}: ${Object.entries(
        result.report.summary,
      )
        .map(([key, value]) => `${value} ${key}`)
        .join(", ")}`,
    );
  }
  return { failures, report: result.report };
}

function scripts(dir) {
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((path) => path.endsWith(".js"));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const dir = resolve(process.argv[2] ?? "dist");
  const canaryList = resolve("canaries.json");
  if (!existsSync(resolve(dir, "index.html")))
    throw new Error(`No build in ${dir}`);
  const already = protectedFiles(dir);
  if (already.length)
    throw new Error(
      `${dir} is already protected (${already.slice(0, 3).join(", ")}${already.length > 3 ? ", ..." : ""}); build it again first`,
    );

  const layout = {
    library: builtLibraryFiles(dir),
    outside: builtRuntimeFolders(),
  };
  if (!layout.outside.length || !layout.library.length)
    throw new Error(
      "src/systemya/stomp-build.json names no STomp runtime folders or rewriter library in this build; run npm run prepare:stomp",
    );
  const { failures, report } = protect(dir, canaryList, layout);

  if (report?.summary) {
    const inventory = vmInventory(dir, report, layout);
    failures.push(...vmProblems(inventory));
    const outside = inventory.outside.length + inventory.library.length;
    console.log(
      `VM: ${inventory.vm.length} of ${inventory.scripts - inventory.runtime.length - outside} scripts (${inventory.classicShell.length} classic with a global shell), ${inventory.runtime.length} shared runtime; STomp's runtime outside it: ${outside} scripts with the literal pool (${inventory.library.length} rewriter library files of statements), ${inventory.inVM.length} in the VM; ${inventory.fallback.length} not VM, ${inventory.unprotected.length} unprotected`,
    );
  }

  const canaries = loadCanaries(canaryList);
  const { files, leaks } = scanDist(dir, canaries);
  if (leaks.length) {
    for (const line of summarize(leaks)) console.error(`leak: ${line}`);
    failures.push(
      `${new Set(leaks.map((l) => l.value)).size} of ${canaries.length} canaries found ${leaks.length} times in ${new Set(leaks.map((l) => l.path)).size} of ${files} served files`,
    );
  } else
    console.log(
      `Leak gate: no canary in ${files} served files (${canaries.length} canaries, plain, base64 and URL-encoded)`,
    );

  failures.push(...checkNeutralDist(dir).map((p) => `not neutral: ${p}`));

  if (failures.length) {
    for (const failure of failures) console.error(failure);
    console.error(`Protected build failed: ${failures.length} problem(s)`);
    process.exit(1);
  }
  console.log(`Protected: ${dir}`);
}
