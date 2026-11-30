import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { parseSync } from "oxc-parser";

/**
 * STomp's rewriter library file (the rewriterLib asset, rl.<stamp>.js) is four statements, one
 * per line: the light library's, then the document bundle's deferred ones (powerMouse build.js,
 * src/version.ts). A proxied top's shell runs the file. The runtime also cuts each statement out
 * of the file's text where a line starts with its assignment and evaluates it alone, and hands a
 * frame the text of a function it made (Function.prototype.toString) to evaluate again (powerMouse
 * src/inject/rewriter.ts fileStatements and deferredText, src/controller/slotLibrary.ts). A VM
 * chunk keeps no such text: the file is one line, and each function reads back as
 * `function () { [native code] }`, so a frame, a cross-site frame and any realm without the
 * shell's copy failed with "the rewriterLib asset has no __<token>Deferred" (systemya.fracit.al,
 * powerMouse g2259dee, 2026-11-29).
 *
 * So the file is cut into its statements before estrogen runs, and each is protected as a file of
 * its own outside the VM (estrogen's literal pool and name passes), assigning its name bare
 * (`<name>=function...;`, which estrogen renames with the rest of the proxy names). Its pool, the
 * one variable estrogen declares before the assignment, is then moved inside the function after
 * its directives, so every text the runtime takes of a statement carries its pool. The four are
 * joined again, one per line, as powerMouse's protected demo site does
 * (scripts/build-demo-site.mjs). scripts/check-vm.mjs lets these statements, and nothing else, be
 * outside the VM.
 */

/** the statements' names in the file's order, as the package spells them (estrogen renames them) */
export const STATEMENTS = Object.freeze([
  "__stompRewriterLight",
  "__stompDeferred",
  "__stompPasskeys",
  "__stompActivation",
]);

/** the file a library's statement is protected as, beside the library (`index` in STATEMENTS) */
export const statementPath = (path, index) =>
  path.replace(/\.js$/, `.statement${index}.js`);

/**
 * The library files under `dir` (relative paths) for the build `build` describes
 * (src/systemya/stomp-build.json): the rewriterLib asset in the runtime folder and in Tor mode's.
 */
export function libraryFiles(dir, build) {
  const name = build?.assets?.rewriterLib;
  if (!name) return [];
  return [build.directory, build.torDirectory]
    .filter(Boolean)
    .map((folder) => `${folder.replace(/^\/|\/$/g, "")}/${name}`)
    .filter((path) => existsSync(join(dir, path)));
}

/** this build's library files, from src/systemya/stomp-build.json */
export function builtLibraryFiles(dir) {
  const manifest = resolve("src/systemya/stomp-build.json");
  if (!existsSync(manifest)) return [];
  return libraryFiles(dir, JSON.parse(readFileSync(manifest, "utf8")));
}

/** Cut a library file the package wrote into its statements, each a file of its own. */
export function splitLibrary(dir, path) {
  const file = readFileSync(join(dir, path), "utf8");
  const statements = [];
  let end = file.length;
  for (let index = STATEMENTS.length - 1; index > 0; index--) {
    const at = file.lastIndexOf(`\nglobalThis.${STATEMENTS[index]}=`, end);
    if (at === -1)
      throw new Error(`${path} has no ${STATEMENTS[index]} statement`);
    statements[index] = file.slice(at + 1, end);
    end = at;
  }
  statements[0] = file.slice(0, end);
  const written = statements.map((statement, index) => {
    const assignment = `globalThis.${STATEMENTS[index]}=`;
    if (!statement.startsWith(assignment))
      throw new Error(
        `${path}'s statement ${index} does not start ${assignment}`,
      );
    const to = statementPath(path, index);
    writeFileSync(join(dir, to), statement.slice("globalThis.".length));
    return to;
  });
  rmSync(join(dir, path));
  return written;
}

/**
 * A protected statement's text with its pool moved inside its function. oxc-parser's ESTree
 * nodes carry UTF-16 offsets into `code` (a pool or literal with non-ASCII text does not shift
 * the slices) and mark a directive's statement with `directive`.
 */
export function poolInside(code, where = "a statement") {
  const fail = (why) => {
    throw new Error(`${where} as estrogen wrote it ${why}`);
  };
  const { program, errors } = parseSync("statement.js", code, {
    lang: "js",
    sourceType: "script",
  });
  if (errors.length) fail(`does not parse: ${errors[0].message}`);
  const assignment = program.body.at(-1);
  const fn = assignment?.expression?.right;
  if (
    assignment?.type !== "ExpressionStatement" ||
    assignment.expression.type !== "AssignmentExpression" ||
    assignment.expression.left.type !== "Identifier" ||
    fn?.type !== "FunctionExpression"
  )
    fail("does not end with its assignment");
  const pools = program.body.slice(0, -1);
  if (
    pools.length > 1 ||
    pools.some((node) => node.type !== "VariableDeclaration")
  )
    fail("has more before its assignment than a pool");
  const statement = code.slice(assignment.start, assignment.end);
  if (!pools.length) return statement;
  let at = fn.body.start + 1;
  for (const node of fn.body.body) {
    if (!node.directive) break;
    at = node.end;
  }
  return (
    code.slice(assignment.start, at) +
    ";" +
    code.slice(pools[0].start, pools[0].end) +
    code.slice(at, assignment.end)
  );
}

/** Join a library's protected statements into its file again, one per line. */
export function joinLibrary(dir, path) {
  const text = STATEMENTS.map((_, index) => {
    const from = statementPath(path, index);
    return poolInside(
      readFileSync(join(dir, from), "utf8"),
      `${path}'s statement ${index}`,
    );
  }).join("\n");
  writeFileSync(join(dir, path), text);
  for (let index = 0; index < STATEMENTS.length; index++)
    rmSync(join(dir, statementPath(path, index)), { force: true });
}

/**
 * Problems with a served library file, read as the runtime reads it: each statement found at the
 * start of a line by its assignment, evaluated alone as the body of a function with its name as
 * the parameter, and its function's text evaluated again the same way. Nothing is called.
 */
export function libraryProblems(text, path = "rewriterLib") {
  const first = /^(?:globalThis\.)?([\w$]+)=function\b/.exec(text);
  const suffix = STATEMENTS[0].slice("__stomp".length);
  if (!first || !first[1].endsWith(suffix))
    return [`${path} does not start with the light library's assignment`];
  const prefix = first[1].slice(0, -suffix.length);
  const names = STATEMENTS.map((name) => prefix + name.slice("__stomp".length));
  const problems = [];
  const made = (statement, name) => {
    const local = statement.replace(`globalThis.${name}=`, `${name}=`);
    return runInNewContext(
      `(function (${name}) {\n${local}\n;return ${name};})()`,
    );
  };
  let end = text.length;
  const statements = [];
  for (let index = names.length - 1; index >= 0; index--) {
    if (index === 0) {
      statements[0] = text.slice(0, end);
      break;
    }
    let at = text.lastIndexOf(`\nglobalThis.${names[index]}=`, end);
    if (at === -1) at = text.lastIndexOf(`\n${names[index]}=`, end);
    if (at === -1) {
      problems.push(`${path} has no line that assigns ${names[index]}`);
      continue;
    }
    statements[index] = text.slice(at + 1, end);
    end = at;
  }
  statements.forEach((statement, index) => {
    if (statement === undefined) return;
    const name = names[index];
    try {
      const fn = made(statement, name);
      if (typeof fn !== "function")
        return problems.push(`${path}: ${name}'s statement makes no function`);
      const text = Function.prototype.toString.call(fn);
      const again = made(`${name}=${text};`, name);
      if (
        typeof again !== "function" ||
        Function.prototype.toString.call(again) !== text
      )
        problems.push(`${path}: ${name}'s function does not keep its text`);
    } catch (error) {
      problems.push(
        `${path}: ${name}'s statement does not evaluate: ${error.message}`,
      );
    }
  });
  return problems;
}
