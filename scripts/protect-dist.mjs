import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { checkNeutralDist } from "./check-neutral-dist.mjs";
import { loadCanaries, scanDist, summarize } from "./check-leaks.mjs";
import { vmInventory, vmProblems } from "./check-vm.mjs";

/**
 * The last step of `npm run build`: protects dist/ in place with estrogen (@sysce/estrogen,
 * estrogen.toml), then runs the leak gate. The build fails if estrogen reports a canary or a
 * script it would leave unprotected, if any served script is outside the VM, if any canary in
 * canaries.json is in a served file (scripts/check-leaks.mjs), or if the output is no longer
 * neutral. estrogen rewrites a tree once: run it on a fresh astro build, never on its own output.
 */

const dir = resolve(process.argv[2] ?? "dist");
const canaryList = resolve("canaries.json");
if (!existsSync(resolve(dir, "index.html")))
  throw new Error(`No build in ${dir}`);
const before = vmInventory(dir);
if (before.scripts !== before.unprotected.length)
  throw new Error(`${dir} is already protected; build it again first`);

const bin = resolve("node_modules/.bin/estrogen");
const base = [
  "-j",
  "4",
  "--config",
  "estrogen.toml",
  "--module-glob",
  "_astro/*.js",
  "--shared-runtime",
  "--no-function-source-warning",
  "--verbose",
];
const estrogen = (...args) => {
  const run = spawnSync(bin, [...base, ...args, dir], { encoding: "utf8" });
  if (run.error) throw run.error;
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
};

/** What estrogen found wrong in a run's output. A page or SVG it had nothing to rewrite is not a
 * problem: estrogen counts it as unprotected (and --check fails on it while the run passes), but
 * the leak gate still reads it. */
function estrogenProblems({ status, out }) {
  const problems = [];
  for (const line of out.split("\n")) {
    const unchanged = /^\s+unchanged\s+(\S.*)$/.exec(line);
    if (unchanged && !/\.(?:html|svg)$/.test(unchanged[1]))
      problems.push(`estrogen left a script unprotected: ${unchanged[1]}`);
    if (
      /^estrogen: /.test(line) &&
      !/^estrogen: \d+ file\(s\): /.test(line) &&
      !/eligible file\(s\) (?:had nothing to rewrite|are unprotected)/.test(
        line,
      )
    )
      problems.push(line);
  }
  if (status !== 0 && !problems.length && !/are unprotected/.test(out))
    problems.push(`estrogen exited ${status}:\n${out}`);
  return problems;
}

const failures = [];
const summary = (out) =>
  out
    .split("\n")
    .find((line) => /^estrogen: \d+ file\(s\): /.test(line))
    ?.replace(/^estrogen: /, "") ?? "stopped before its summary";

// A dry run with the canary list first: estrogen's own canary check over what it would write.
const check = estrogen("--check", "--canary", canaryList);
const checkProblems = estrogenProblems(check);
failures.push(...checkProblems.map((p) => `--check: ${p}`));
console.log(`estrogen --check: ${summary(check.out)}`);

// The run itself takes the canary list too (its markup pass hides a canary <title> or <meta>
// and encrypts a canary-bearing inline script), unless the dry run already found a canary:
// estrogen then stops at the first file and leaves the rest of the tree unprotected, and the
// leak gate below could only report part of what leaks.
const canaryFound = checkProblems.some((p) => /canary/.test(p));
const run = canaryFound ? estrogen() : estrogen("--canary", canaryList);
failures.push(...estrogenProblems(run));
console.log(`estrogen: ${summary(run.out)}`);

const inventory = vmInventory(dir);
failures.push(...vmProblems(inventory));
console.log(
  `VM: ${inventory.vm.length} of ${inventory.scripts - inventory.runtime.length} scripts (${inventory.classicShell.length} classic with a global shell), ${inventory.runtime.length} shared runtime, ${inventory.fallback.length} fallback, ${inventory.unprotected.length} unprotected`,
);

const canaries = loadCanaries(canaryList);
const { files, leaks } = scanDist(dir, canaries);
if (leaks.length) {
  for (const line of summarize(leaks)) console.error(`leak: ${line}`);
  failures.push(
    `${new Set(leaks.map((l) => l.value)).size} of ${canaries.length} canaries found ${leaks.length} times in ${new Set(leaks.map((l) => l.file)).size} of ${files} served files`,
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
