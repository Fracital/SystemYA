import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Which served scripts estrogen compiled to its bytecode VM, read from the JSON report of the run
 * that protected the tree (`--report`, which scripts/protect-dist.mjs keeps at REPORT, outside
 * dist/ so it is never served). A script counts as VM when the report says `vm`, `vm-shared`
 * (imports the shared runtime) or `vm-classic` (a classic script whose page globals, the UI's ep
 * and ma, are declared natively around its VM). The shared runtime is the one served script
 * estrogen added, so the report does not list it: it must be the file every `vm-shared` chunk
 * imports. Any other served script the report does not list, or lists as anything but VM, fails.
 */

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

export function vmInventory(dir, report) {
  const root = resolve(dir);
  const result = {
    scripts: 0,
    vm: [],
    classicShell: [],
    runtime: [],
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
  for (const name of readdirSync(root, { recursive: true })) {
    const path = String(name);
    if (!path.endsWith(".js")) continue;
    result.scripts++;
    const file = listed.get(path);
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

/** Problems with an inventory: every served script in the VM, one shared runtime. */
export function vmProblems(inventory) {
  const problems = [...inventory.problems];
  for (const path of inventory.unprotected)
    problems.push(`not protected: ${path}`);
  for (const path of inventory.fallback) problems.push(`not VM: ${path}`);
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
  const inventory = vmInventory(dir, report);
  console.log(JSON.stringify(inventory, null, 2));
  const problems = vmProblems(inventory);
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exit(1);
}
