import { test } from "node:test";
import assert from "node:assert/strict";
import {
  retireStaleWorkers,
  scriptGone,
  staleScopes,
} from "../src/systemya/retire-workers.ts";

const origin = "https://systemya.example";
const current = ["/vendor/0a1b2c3d/", "/vendor/4e5f6a7b/"];

test("only another build's scopes under the runtime root are stale", () => {
  assert.deepEqual(
    staleScopes(
      [
        `${origin}/vendor/0a1b2c3d/`,
        `${origin}/vendor/4e5f6a7b/`,
        `${origin}/vendor/rt/`,
        `${origin}/vendor/99999999/`,
        `${origin}/ui/`,
        `https://other.example/vendor/rt/`,
      ],
      origin,
      "/vendor/",
      current,
    ),
    [`${origin}/vendor/rt/`, `${origin}/vendor/99999999/`],
  );
});

const reply = (status, type) => async () =>
  new Response(null, { status, headers: { "content-type": type } });

test("a script is gone when the edge answers with the app's page or a 404", async () => {
  assert.equal(await scriptGone("x", reply(200, "text/html")), true);
  assert.equal(await scriptGone("x", reply(404, "text/html")), true);
  assert.equal(
    await scriptGone("x", reply(200, "application/javascript")),
    false,
  );
  // unsure is not gone
  assert.equal(await scriptGone("x", reply(503, "text/html")), false);
  assert.equal(
    await scriptGone("x", async () => {
      throw new TypeError("offline");
    }),
    false,
  );
});

test("a stale registration is retired only once its build left the edge", async () => {
  const unregistered = [];
  const registration = (path, script) => ({
    scope: `${origin}${path}`,
    active: script ? { scriptURL: `${origin}${path}${script}` } : null,
    waiting: null,
    installing: null,
    unregister: async () => {
      unregistered.push(path);
      return true;
    },
  });
  const served = new Set([
    `${origin}/vendor/0a1b2c3d/sw.11111111.js`,
    `${origin}/vendor/rt/sw.22222222.js`,
  ]);
  const retired = await retireStaleWorkers({
    root: "/vendor/",
    current,
    origin,
    container: {
      getRegistrations: async () => [
        registration("/vendor/0a1b2c3d/", "sw.11111111.js"),
        // the build before: its files are still on the edge, a tab may run on it
        registration("/vendor/rt/", "sw.22222222.js"),
        // older than the edge keeps
        registration("/vendor/99999999/", "sw.33333333.js"),
        // a registration whose worker never installed
        registration("/vendor/88888888/", null),
      ],
    },
    fetcher: async (url) =>
      new Response(null, {
        headers: {
          "content-type": served.has(url)
            ? "application/javascript"
            : "text/html",
        },
      }),
  });
  assert.deepEqual(unregistered, ["/vendor/99999999/", "/vendor/88888888/"]);
  assert.deepEqual(retired, [
    `${origin}/vendor/99999999/`,
    `${origin}/vendor/88888888/`,
  ]);
});
