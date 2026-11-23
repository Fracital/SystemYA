import { defineConfig } from "astro/config";
import { staticClientObfuscator } from "./scripts/static-client-obfuscator.mjs";

// systemya.fracit.al is an nginx static root. The edge proxies Holt (/room/), games (/v1/games/,
// /cdn/) and Fracital Accounts (/api/).
// Do not attach website2's Node middleware or generate any /room, /v1, /cdn or /api files.

// `npm run dev` and `npm run preview` only serve files, so they forward the edge's paths to the
// live site: chat, games and accounts then work on localhost too. The edge checks Origin, so it is
// rewritten to the live site's, and cookies lose their Domain so the browser keeps them for
// localhost. Dev only; nothing here reaches the build.
const EDGE = "https://systemya.fracit.al";
const edgeRoute = {
  target: EDGE,
  changeOrigin: true,
  secure: true,
  ws: true,
  configure(proxy) {
    proxy.on("proxyReq", (req) => {
      if (req.getHeader("origin")) req.setHeader("origin", EDGE);
      const referer = req.getHeader("referer");
      if (typeof referer === "string")
        req.setHeader("referer", EDGE + new URL(referer).pathname);
    });
    proxy.on("proxyReqWs", (req) => {
      req.setHeader("origin", EDGE);
    });
    proxy.on("proxyRes", (res) => {
      const cookies = res.headers["set-cookie"];
      if (cookies)
        res.headers["set-cookie"] = cookies.map((c) =>
          c.replace(/;\s*Domain=[^;]+/i, ""),
        );
      const location = res.headers.location;
      if (typeof location === "string" && location.startsWith(EDGE))
        res.headers.location = location.slice(EDGE.length) || "/";
    });
  },
};
const edgeProxy = Object.fromEntries(
  ["/api/", "/room/", "/cdn/", "/v1/"].map((path) => [path, edgeRoute]),
);

export default defineConfig({
  site: "https://systemya.fracit.al",
  output: "static",
  build: {
    format: "preserve",
  },
  devToolbar: { enabled: false },
  vite: {
    server: { proxy: edgeProxy },
    preview: { proxy: edgeProxy },
    // A page's stylesheet is emitted by the prerender build, which names assets from here.
    build: {
      rolldownOptions: {
        output: { assetFileNames: "_astro/[hash][extname]" },
      },
    },
    // Every built browser file is named by hash only, so no served file name says what it does:
    // a page script would otherwise ship as SystemYALayout.astro_astro_type_script_index_0_lang
    // .<hash>.js, a shared chunk as stomp-oauth.<hash>.js, a stylesheet after its page.
    environments: {
      client: {
        build: {
          rolldownOptions: {
            output: {
              entryFileNames: "_astro/[hash].js",
              chunkFileNames: "_astro/[hash].js",
              assetFileNames: "_astro/[hash][extname]",
            },
          },
        },
      },
    },
    plugins:
      process.env.SYSTEMYA_OBFUSCATE === "1" ? [staticClientObfuscator()] : [],
  },
});
