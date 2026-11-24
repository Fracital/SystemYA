import { spawnSync } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * @sysce/stomp's nightly tarball carries dist/. A git pin does not, unless its
 * prepack build ran, and this install skips dependency build scripts. The
 * submodule is that same commit (vendor/powermouse): build it and copy dist/
 * in, so prepare:stomp has the runtime the pin names.
 */
const root = resolve("node_modules/@sysce/stomp");
const dist = resolve(root, "dist/serviceWorker.js");
if (existsSync(dist)) {
  console.log("STomp dist is already installed");
} else {
  const source = resolve("vendor/powermouse");
  if (!existsSync(resolve(source, "package.json")))
    throw new Error(
      "No STomp dist and no vendor/powermouse. Run: git submodule update --init vendor/powermouse",
    );
  const run = (args) => {
    const done = spawnSync("npm", args, { cwd: source, stdio: "inherit" });
    if (done.error) throw done.error;
    if (done.status !== 0)
      throw new Error(`npm ${args.join(" ")} exited ${done.status}`);
  };
  if (!existsSync(resolve(source, "node_modules"))) run(["ci"]);
  run(["run", "build"]);
  cpSync(resolve(source, "dist"), resolve(root, "dist"), { recursive: true });
  if (!existsSync(dist)) throw new Error(`STomp built without ${dist}`);
  console.log("STomp dist built from vendor/powermouse");
}
