# SystemYA static deployment

SystemYA is a static Astro site published to `https://systemya.fracit.al`.
CI builds `dist/` and rsyncs it to `/var/www/systemya` on the edge, where nginx
serves it. DNS, nginx, certificates, Holt and the backend hosts are configured
outside this repository.

## Routes

Every page is a number on `/`, kept in the route book,
`src/systemya/routes.ts`. No address names a page.

| Address | Page                                                                |
| ------- | ------------------------------------------------------------------- |
| `/`     | Home                                                                |
| `/?1`   | Theatre (`/?1&category=action&sort=nameASC&page=2`, `/?1&q=mario`)  |
| `/?2`   | Browser page (`/?2#<fragment>`, see "Browser page")                 |
| `/?3`   | Chat, embedding `/room/` in an iframe                               |
| `/?4`   | Support                                                             |
| `/?5`   | Contact                                                             |
| `/?6`   | Privacy                                                             |
| `/?7`   | Account (Fracital Accounts)                                         |
| `/?8`   | Insta-Proxy (the 2022 bookmark page)                                |
| `/?9`   | Flash player, shown in the browser page's frame (see "Player page") |

Extra state follows the number with `&`, and a fragment stays a fragment. An
unknown or retired number shows the not-found page.

How a page is served:

- The edge serves `index.html` for `/` and every `/?N`. `index.html` carries
  every page of the book as a `<template>` (`SystemYALayout.astro`, from
  `src/systemya/route-pages.ts`). A small inline script, built from
  `routes.ts`, puts the page the address names into `#root` while the page
  parses, so there is no flash of the home page.
- In-site navigation goes through Astro's `ClientRouter`.
  `src/systemya/router.ts` builds the next document from the templates instead
  of fetching it, so history, scrolling, Back and Forward and the
  `astro:page-load` events work as before and nothing is requested. All CSS
  and page scripts are in the shared layout bundle, so every page renders the
  same from any entry. The exception is the browser page: every move into or
  out of `/?2`, and from `/?2` to `/?2` (other than a fragment change), is a
  full page load. The edge isolates only that page (COOP and COEP), and only a
  fresh document names the current build's UI and runtime files.
- Links in the 2022 snapshots keep their old paths in `src/systemya/snapshots/`.
  `bookLinks()` rewrites them at build time, so the site shows and follows
  `/?1`, never `/theatre.html`. Code builds addresses with
  `routeHref(page, query)`; the browser page's is `routeHref("app")`
  (`APP_PATH` in `src/systemya/proxy.ts`).

The old paths still work. `/theatre.html`, `/support.html`, `/contact.html`,
`/privacy.html` and `/bookmark.html` are built, and so are the `account/`,
`chat/` and `app/` folders (`account/index.astro` and so on), so that direct
links and email links keep loading. Each carries only its own page. On load
the address becomes the page's number with its query and fragment kept
(`/theatre.html?category=action` becomes `/?1&category=action`,
`/app/#x` becomes `/?2#x`). The first navigation from one of these fetches the
next number from the edge (which answers with `index.html`); after that the
templates are local. Extensionless spellings (`/theatre`, `/privacy`) and
`/chat.html` reach `index.html` through the edge's fallback and resolve the
same way. Nothing on the site links to an old path.

Email and redirect links come back to the old paths and keep their
parameters: Fracital's reset link `/account/?reset=1&token=...` becomes
`/?7&reset=1&token=...`, and `/account/?verified=1` and `?error=...` likewise.
The account page reads them (without the route number, `routeQuery()`) and
then sets the address to `/?7`.

### Adding or removing a page

1. Add the Astro page and its markup as before, and the page key to
   `SystemYAPage` in `src/systemya/snapshot.ts`.
2. In `src/systemya/routes.ts`, add the key to `RoutePage`, `PAGES` (title,
   full screen) and `OLD_PATHS` (its built path), and append a line to `BOOK`
   with the next number after the highest one already there, counting
   retired ones, and today's date as `since`.
3. Link to it with `routeHref("<key>")`, or with its old path in a snapshot.
4. To remove a page, keep its line and set `retired` to the day it goes. Its
   number is never given out again, and its address shows not-found.

`tests/routes.test.mjs` checks the book (numbers unique and increasing, the
first numbers never moving, one live number per page, titles matching the
page files), the old-path and email-link mapping and the entry script.
`tests/routes-browser.test.mjs` drives a built `dist/` in headless Chrome when
`PLAYWRIGHT_CORE` (and `CHROME`) are set, and is skipped otherwise.

### Edge paths

| URL                        | Served by                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `/ui/`, `/vendor/<8 hex>/` | The browser UI and STomp's runtime, copied in by `prepare:stomp` (the runtime's two folders minted per build) |
| `/vendor/pl/`              | The Flash player (`@ruffle-rs/ruffle`), copied in by `prepare:stomp`                                          |
| `/room/`                   | Edge proxy to Holt, platform `systemya`, including realtime WebSockets. The edge adds the license.            |
| `/v1/games/`               | Edge proxy to Holy Unblocker's games catalog API                                                              |
| `/cdn/`                    | Edge proxy to Holy Unblocker's SDK and game CDN                                                               |
| `/api/`                    | Edge proxy to the Fracital server (Fracital Accounts)                                                         |

The build must not write files under `room/`, `v1/`, `cdn/` or `api/`. For an
unknown path the edge serves `/index.html` with status 200, and the frontend
renders its own not-found page.

## Accounts and chat

SystemYA has no backend of its own. Visitors sign in with Fracital Accounts
through the `/api/` proxy: email and password, Discord, Google, GitHub,
Last.fm, Terbium Accounts and passkeys, plus password reset and email
verification. The client is `src/fracital/`, ported from Fracital's
`src/libs` with the crypto codecs unchanged.

Providers only call back to Fracital's auth host (`https://fracit.al`), so
OAuth and Last.fm run through STomp (`src/fracital/stomp-oauth.ts`):

1. The sign-in starts on this host (`/api/auth/sign-in/social` with
   `disableRedirect`, `/api/auth/link-social`, or `/api/auth/lastfm/url`).
   Fracital sets its state cookie here and returns the provider's URL.
2. The provider's pages run in the STomp view.
3. A STomp request rule answers `https://fracit.al/api/auth/callback/<provider>`
   (and `/api/auth/lastfm/callback`) with a 204, and the request event hands
   over the code and state.
4. The same callback is replayed on this host. Fracital checks the state
   cookie, exchanges the code and sets the session here.

Browsers without service workers fall back to a popup on `fracit.al`, which
only works once Fracital lists `https://systemya.fracit.al` in
`BETTER_AUTH_TRUSTED_ORIGINS`. The cross-site sign-in hub needs that entry too.

Holt reads the visitor's identity from `/api/me/chat` on the same proxy. A
signed-in visitor posts in the chat (`/?3`) under their Fracital username.
Guests can read public channels but cannot post. Holt links to the platform's
views by setting the parent page's hash (`#/account`);
`src/systemya/chat-links.ts` turns those into a navigation to the page's number
(`/?7`, `/?1` and so on) that replaces the hash's history entry, so Back
returns to the chat.

The edge has no `/wisp/` route. STomp uses Fracital's public relay,
`wss://holywisp.fracit.al/` (`src/systemya/stomp-config.json`).

## Browser page

The browser page (`/?2`; its old path `/app/` still works) shows powerMouse's
browser UI full size under the navbar, in a
same-origin frame (`src/systemya/proxy.ts`). The UI is the `demo/public`
folder of the `vendor/powermouse` submodule. After a clone, run
`git submodule update --init vendor/powermouse`. `npm run prepare:stomp` (run
by `dev` and `build`) copies it to `public/ui/` and STomp's runtime to two folders under
`public/vendor/` (below). They are generated and ignored by git.

The runtime's folders get new names every build, as its files do: eight hex
digits under `runtimeRoot` in `stomp-config.json` (`/vendor/`), one for the
normal service worker's scope (`directory`) and one for Tor mode's
(`torDirectory`), written to `src/systemya/stomp-build.json`. So no served
path stays the same from build to build. The root stays fixed because the edge
sends the browser page's embedder policy (`require-corp`) for `/ui/` and
`/vendor/`. `prepare:stomp` deletes the folders earlier builds left under
`public/vendor/` (minted ones and the old fixed `rt`, `rs` and `st`) and keeps
`pl`. Each deploy therefore registers the worker at a new scope. A tab open
across the deploy keeps the last build's worker, whose files the edge keeps for
72 hours (`keep-recent.mjs`). The browser page, and sign-in when it starts
STomp, unregister another build's registration under `/vendor/` once its worker
script is gone from the edge (`src/systemya/retire-workers.ts`), so
registrations do not pile up. STomp's cookie jar and storage databases belong
to the origin, not to a scope, so a new folder loses no browsing data.

The copy changes only fixed strings: the runtime's paths, the transports
(served as `.js`, because the edge serves `.mjs` as a download), the title,
the branding and the version line. Each replacement must match its stated
count, so an upstream change that moves one stops the build. The rewrites of
the homepage Settings and browser menu's `Proxy` submenu also turn it into
`Connection`: its HTML IDs, JavaScript references, CSS selectors and accessible
label must change together. `tests/browser-ui.test.mjs` checks the complete
mapping whenever the vendored UI has that menu. The rewrites of
the demo's folder (`'/pm/`, `"/pm/`, `url('/pm/`) may match none, because a
reference left to that folder, or to a file the build does not serve, stops
the build anyway. Some parts of the UI are powerMouse's own site's, and the
copy leaves them out where the UI has them (`uiFeatures()` in
`prepare-powermouse.mjs`): the installable app (its manifest link, the
`theme-color` meta and the Install menu item; `manifest.webmanifest`,
`app-worker.js` and the app icons are not copied, so the UI never registers
the app worker), the Tor box of a UI from before the in-browser Tor client (it was a
server's Tor relay, which SystemYA has not: the box is hidden there and a saved Tor choice is
not read), the opt-in call mode of a UI from before
dialing was the default (`?mode=just-call-stomp`, which stays off there),
vibeOS (left out: the UI loads it only where its config names a directory
for it, and SystemYA's names none) and Download, the home page's button that saves the UI as one `offline.html`. SystemYA serves
no `offline.html`, so Download is hidden unless `offline` in
`src/systemya/stomp-config.json` names one: a URL (another origin's must
answer with CORS, as `https://stomp.fracit.al/offline.html` does) or a file
name under the runtime's directory. `proxy-frame.js` hands it to the UI as
`STOMP_ASSETS.offline`, and the saved copy carries the page's own wisp
relay.

Tor mode is the UI's in-browser Tor client (powerMouse `demo/public/tor-client/`, arti
compiled to wasm by tor-js), which needs no server: the browser builds the circuits and the
public relay above carries only TCP to Tor relays. `tor-js` is a devDependency pinned to the
Fracital build powerMouse pins (`github:Fracital/tor-js#<commit>`; keep the two the same).
`prepare-powermouse.mjs` bundles the client's transport and its SharedWorker, each with
tor-js's `wasm-file` entry inside, into `/ui/ky.<stamp>.js` and `/ui/kz.<stamp>.js`, beside
arti's wasm as `/ui/kw.<stamp>.wasm` (the bundles name it so, relative to themselves), points
the UI's Tor descriptor at them and sets `torClient` in the UI's config, so the toggle is
offered. Tor mode is a profile of its own and its service worker has a scope of its own, as
powerMouse's `/stomp-tor/`: the build's `torDirectory`, where
`prepare-stomp.mjs` copies the runtime's scoped files (the worker and what the controller
names by its assets, 8.8 MB) again; the transports and the page's scripts stay in
`directory`. No served name, frame address or tab address has the word: the transport
worker's script address carries the profile's `profile=tor`, as it does on powerMouse.

The UI keeps its own frame's
address as `/ui/ix.<stamp>.html?<token>#<route>`; the token is the UI's,
never written to the page's address, which stays `/?2#<route>`. SystemYA's
light and dark show in the UI as its SystemYA Light and Dark themes
(`src/systemya/ui-theme.ts`), and the pages in it take that scheme unless
the visitor picks one in its Page appearance setting. The UI's scripts and
pages get short names with a stamp minted per build (`ma.<stamp>.js`), as do
the runtime's files and STomp's page globals. An asset STomp names that is no
file of the package (`NAME_ONLY` in `prepare-stomp.mjs`: the call page,
`callPage`, which the service worker makes for a controller that dials)
gets a stamped name too (`pg.<stamp>.html`) when the package's
`DEFAULT_ASSETS` has it, and nothing is copied for it. Since 623ea88 the UI
dials by default where the browser has the Navigation API, so every tab's
frame has that page's address, `/vendor/<folder>/pg.<stamp>.html`, and no site's. The names are written
to `src/systemya/stomp-build.json`. `src/systemya/proxy-frame.js` runs inside the
UI and passes those names to STomp. `prepare:stomp` updates the folders in
place, so a running `npm run dev` picks up the new files.

The epoxy transport is `@mercuryworkshop/epoxy-transport`, installed from a
commit on the `dist` branch of `Fracital/EpoxyTransport` (powerMouse builds
it, see its `deploy/epoxy/`). `package.json` pins the full commit by
`git+https://` URL, the same build STomp pins in powerMouse's
`devDependencies`. Keep the two equal: STomp is tested only with its own pin,
and an older epoxy can break it (nightly 202611190550 hung every page with
`webTransport` on next to the 2026-11-10 build, which lacks epoxy-tls fix
0075). `prepare:stomp` serves `dist/index.mjs` as `ln.<stamp>.js` and the
wasm it loads by name, `dist/epoxy.wasm`, as `ln.<stamp>.wasm`, with the name
in the script rewritten to match; stomp-h3 (`dist/h3/`) goes the same way as
`q3.<stamp>.js` and `q3.<stamp>.wasm`. A build that no longer names its wasm
stops `prepare:stomp`. To move it by hand, set the full commit in
`package.json`, run `npm install`, then `npm test` and `npm run build`.

The fragment never holds a readable address. A visit starts as
`/?2#<base64url of the XOR-encoded URL>`. Once the UI loads, the fragment
becomes the UI's sealed route (`#html/...`) and follows browsing with
`replaceState`, so reload, Back and Forward work. A fragment typed into the
address bar opens at once. `/?2` with no fragment shows the UI's landing
page. The navbar and home search, every link to another site and game
launches open here: `openProxy(url)` for a site, `openFrame(src, title)` for
a same-origin page without the proxy. The UI's commit list comes from
GitHub's public API, called from the browser.

## Player page

The player page (`/?9`) is website2's `/flash` page: it plays one SWF with
the self-hosted build of `@ruffle-rs/ruffle`, pinned exactly in
`package.json` (the version website2 ships). `prepare:stomp` runs
`scripts/prepare-player.mjs`, which copies it to `public/vendor/pl/` under
neutral names: the entry as `pl.<hash>.js` (the hash is of the package's own
entry), its core chunks as `pc.<hash>.js` and its `.wasm` files under their
content-hash names, with the entry's references renamed to match. Each rename
must match, so an upstream change stops the build. The folder and
`src/systemya/player-build.json` (the entry's name) are generated and ignored
by git. The edge serves `.wasm` as `application/wasm`, which the player needs.

The page's template is only its `<main>`, without the navbar. A Flash launch
opens `/?9#<code>` with `openFrame`, so it shows full size in the browser
page's frame, under the navbar. `<code>` is the SWF's same-origin path in the
fragment code of `proxy-hash.ts`. Opened on its own, `/?9` moves itself into
that frame and replaces its history entry (`src/systemya/player.ts`).

## Protected build

The last step of `npm run build` is `scripts/protect-dist.mjs`. It runs
estrogen (`@sysce/estrogen`, pinned exactly, settings in `estrogen.toml`) over
`dist/` in place. SystemYA's own scripts, the player included, are compiled to
estrogen's bytecode VM, with one shared VM runtime. STomp's runtime is not:
every script in its two folders (`stomp-build.json` `directory` and
`torDirectory`: the inject bundles, the service worker, the workers, the
rewriter library, the controller and the transports) takes estrogen's literal
pool and name passes instead (`--no-vm-glob`: every string encrypted, every
name renamed), as powerMouse's protected demo treats its `runtime/**`. A
proxied page's code runs through the inject's hooks on nearly every property
access, and in the VM each hook ran in the bytecode interpreter: a Google
search, answered with Google's reCAPTCHA page, held the tab's main thread for
31 s in Brave 158 (2026-11-30).

The rewriter library (the `rewriterLib` asset, `rl.<stamp>.js`) needs one more
step. The runtime cuts that file's four statements out of its text by the line
each starts on, and hands frames the text of the functions it made, which a
VM chunk does not keep: with the file in the VM, every proxied page raised `the
rewriterLib asset has no __<token>Deferred` (powerMouse g2259dee, 2026-11-29).
So `scripts/rewriter-library.mjs` cuts the file into its statements, estrogen
protects each as a file of its own, the pool of each is moved inside its
function, and the four are joined again one per line, as powerMouse's
protected demo does. The build then reads each statement back as the runtime
does.

estrogen writes no header (`--marker ""`), so no served file names it, and its
JSON run report (`--report`) goes to
`node_modules/.cache/systemya-protect/report.json`, outside `dist/`. The proxy
rename takes one name map per build (`[proxy] scope = "build"`) for every
script, page, stylesheet and wasm file. STomp's store names take fixed
substitutes (`store_tokens`), so a visitor's cookies, settings and caches
survive a deploy, and `wisp` stays as is where it is the option key an outside
caller passes (`keep_keys`). The step then runs the leak gate. The build fails
when any of these hold:

- estrogen finds a canary from `canaries.json` in what it writes, or leaves a
  file unchanged
- a script of SystemYA's own is not in the VM by the report, or is not the one
  shared runtime; a script in STomp's runtime folders is in the VM, or is not
  a literal-pool file the report lists; or a rewriter library file has a
  statement the report does not list as one (`scripts/check-vm.mjs`)
- a rewriter library statement is not found at the start of its line, does not
  evaluate to a function, or its function's text does not evaluate again
  (`scripts/rewriter-library.mjs`)
- a canary from `canaries.json` is in any served file, as written, in base64
  or URL-encoded (`scripts/check-leaks.mjs`)
- the output is no longer neutral

`canaries.json` lists the strings that identify the browser page's proxy:
STomp's globals, exports, headers and store names, the epoxy and libcurl
transports, powerMouse, Wisp, the bare and UV names, the relay and site hosts,
and the config keys. `npm run canaries` regenerates it from the package sources
(`scripts/make-canaries.mjs`); rerun it after a STomp update. A canary must be
8 characters or longer, or 5 when it holds a character base64 never uses,
because estrogen's encrypted string pools are base64 text that could spell a
shorter one by chance.

`npm run verify:leaks [dir] [list]` and `npm run verify:vm [dir] [report]` run
the two checks on their own. estrogen rewrites a tree only once, and with no
header nothing in `dist/` shows that it ran, so the step keeps the hashes of
every file estrogen wrote in `node_modules/.cache/systemya-protect/` and
refuses a tree that still holds one of them. Rebuild before protecting again.

## GitHub workflows

- `.github/workflows/ci.yml` runs on pull requests and on pushes to branches
  other than `main`: `npm ci`, `npm run verify`, `npm run build` and
  `scripts/verify-static-dist.mjs`.
- `.github/workflows/deploy.yml` runs on pushes to `main` and on manual
  dispatch. The build job repeats those checks and uploads `dist/` as an
  artifact. The deploy job rsyncs it to the edge. Deploys run one at a time
  with `cancel-in-progress: false`.
- `.github/workflows/stomp-update.yml` keeps STomp current. See "Keeping
  STomp current" below.
- Every job runs on divide's self-hosted runners, not GitHub's hosted ones.
  CI, the build and the STomp updater use the `ci` runner group (CT 208, the
  untrusted pool, labels `divide` and `ci`): public internet only, no deploy
  secrets. The deploy job uses the `deploy` group (`divide-deploy` on CT 204,
  labels `divide` and `deploy`), which admits only `deploy.yml` on `main`. That
  runner is persistent and shared with powerMouse, so the deploy writes its SSH
  key and config under `RUNNER_TEMP` (rsync finds them through
  `RSYNC_RSH`) and deletes them when the job ends. Pull requests from forks
  wait for approval before they run. The runners are described in the infra
  repo's `docs/divide-ci-runner.md`.
- `scripts/verify-static-dist.mjs` requires `dist/index.html` and rejects
  reserved edge paths, server build output, likely credentials and unexpected
  symlinks.
- The deploy's deleting pass keeps every file of the deploys in the 72 hours
  before the last one (`scripts/keep-recent.mjs`, fed `rsync --list-only` of
  the edge, taken before the upload). Each build renames the browser UI and
  the runtime, and a page loaded before a deploy (an open tab, its service
  worker, or a page that Back or Forward takes from the browser's cache) still
  names its own build's files. Deleted, the edge's fallback answers them with
  the SystemYA shell, which shows "Page not found" in the browser page's frame
  or, under its embedder policy, a blocked frame.

### Keeping STomp current

powerMouse publishes its `master` branch to npm as `@sysce/stomp@nightly`
at 07:17 UTC and on a manual run, and only publishes a commit whose CI
passed. `stomp-update.yml` moves SystemYA to each new nightly by itself:

- Triggers. powerMouse's nightly workflow sends this repository a
  `repository_dispatch` of type `stomp-nightly` with the version it published
  in `client_payload.version`, so the update starts within minutes of the
  publish. The schedule checks every 5 minutes (GitHub's shortest), the fallback
  for a lost dispatch and while powerMouse has no dispatch token. "Run workflow"
  tries now, optionally with a specific `version` and with `dry_run`, which
  runs every check (on the pin itself when it is current) and pushes nothing.
- The probe job reads the pin on `main` and npm, and stops in seconds when
  both are current. A dispatched version can take minutes to reach the
  registry, so the probe waits for it, up to 20 minutes. The package only
  moves to a version published after the pinned one, and the
  `vendor/powermouse` submodule moves to the commit the version was built
  from (its `gitHead`), only forward along `master`, so the UI and the runtime
  always come from the same tested commit. A manual run with a `version` may
  go back.
- The epoxy transport moves with STomp. STomp lists
  `@mercuryworkshop/epoxy-transport` only in its `devDependencies`, so a STomp
  bump alone never moves it. Each bump reads that entry from the version it
  lands on (`npm view @sysce/stomp@<version> devDependencies --json`), sets
  SystemYA's dependency to exactly that spec and runs `npm install`; the full
  gate then runs as usual, and the "only the pin changed" check counts
  `package.json` and `package-lock.json` as the pin. When the entry is missing,
  or is neither a git URL with a full commit nor an exact version, the update
  fails with an error that says so (and opens the issue) instead of guessing.
  The commit message names the epoxy move. The probe looks only at STomp and
  the submodule, so an epoxy pin that drifts while both are current waits for
  the next nightly or a bump by hand.
- The check job holds no write token. It bumps `package.json` and
  `package-lock.json` and the submodule, then runs the same checks as CI and
  the deploy: `npm ci`, `npm run verify`, `npm run build` (which runs
  `prepare:stomp`, so every patch and stamped name, and the neutrality check
  in `verify-static-dist.mjs`) and the deploy contract. After that,
  `scripts/stomp-smoke.mjs` starts STomp from `dist/` in headless Chrome and
  opens a page through the public relay. Nothing else in the build starts
  STomp. Registry and network steps get four tries, for a tarball that is not
  served yet. The check fails if anything but the pin changed, so the
  updater never touches SystemYA's own settings, such as `webTransport` in
  `src/systemya/stomp-config.json`.
- If all of that passes, `github-actions[bot]` commits the change to `main`.
  A push made with `GITHUB_TOKEN` starts no workflow, so the publish job
  starts `deploy.yml` with `gh workflow run`, finds that run and waits for it
  to pass.
- If `main` moved during the check, nothing is pushed: the publish job starts
  the workflow again, which bumps and tests on top of the new `main`, up to
  three times in a row. Runs wait for each other (one concurrency group), so
  two updates never race.
- If a check fails, `main` keeps its pin and the workflow opens an issue titled
  "STomp update needs attention", or comments on the one already open. The
  issue quotes the error lines (a patch that no longer matches names its file,
  its number in `patches()` and the string; a file the UI names but the build
  does not serve names the upstream file), the failed step and how to
  reproduce it. If the deploy fails, the issue says so. The schedule
  retests a version that failed every 6 hours; a new nightly, a dispatch or a
  manual run tests at once. The next update that passes closes the issue, as
  does a scheduled probe that finds `main` current and its last deploy passed.

The workflow needs no secrets beyond the `GITHUB_TOKEN` that Actions
provides. The dispatch is sent from powerMouse with a token of its own (a
fine-grained token with Contents read and write on this repository); without
it the 5-minute schedule still picks up every nightly within minutes.

The `build` script runs `prepare:stomp`, `astro check`, `astro build` and the
static output check. website2's SDK build (`npm run build:sdk`) is not part of
it, because the edge already serves `/cdn/`.

rsync runs in two passes. The first copies everything except HTML. The second
copies all files and deletes old ones, so new pages only go live after their
assets exist. A stale tab that requests a deleted hashed chunk gets
`index.html` back; the layout listens for Vite's `preloadError` and reloads
once.

After the upload the workflow requests `/`, `/room/` and `/cdn/index.js` and
fails if any of them does not return success.

## Deploy credentials

The deploy job uses one GitHub Actions secret, `SYSTEMYA_DEPLOY_KEY`: a
restricted SSH key authorized by the edge operator. It is never committed,
placed in `.env`, or written into documentation or workflow YAML. The build job
cannot read it.

The workflow pins the SSH host keys for the edge and for divide, and reaches
`systemya@172.16.5.10` with `ProxyJump root@91.199.82.174`. A forced rsync
command limits writes to `/var/www/systemya`. The rsync destination is
`edge:`, relative to that directory.

Holt's license lives only in the edge's configuration. It is not a secret of
this repository and never reaches the frontend.

## Setup

1. Add the deploy key as the repository secret `SYSTEMYA_DEPLOY_KEY`.
2. Open a pull request. CI runs without the deploy secret.
3. Merge to `main` or run the Deploy workflow by hand. Every push to `main`
   deploys to production.

## Local development

```sh
npm ci
npm run verify
npm run dev
npm run build
npm run preview
```

The local server has no `/room/`, `/cdn/` or `/api/` proxy, so chat, the games
catalog and sign-in do not work locally. Do not replace them with fake
client-side services. `npm run build:obfuscated` is an optional Vite
client-chunk obfuscation build and is not part of CI.

To verify an uncommitted powerMouse checkout before its next nightly, build
powerMouse first, then run SystemYA's normal tests and build with an explicit
local worktree path:

```sh
cd ../powermouse && npm run build
cd ../SystemYA
SYSTEMYA_POWERMOUSE_WORKTREE=../powermouse npm run verify
SYSTEMYA_POWERMOUSE_WORKTREE=../powermouse npm run build
npm run verify:static
```

This uses that checkout's runtime, epoxy/libcurl transports, Tor client and
browser UI together. The usual build, with the variable unset, uses the pinned
npm package and Git submodule. The override does not change those pins and
must not be used for production deployment.

## Website2 legacy code

`sdk/`, the website2 utilities in `scripts/`, `run-server.js`, `runtime.js`,
`Dockerfile` and the related configuration are kept as reference and tooling.
website2's non-static pages are in `legacy/website2/pages/` and its Node
middleware is `legacy/website2/middleware.ts`. Neither is in Astro's route
tree, and the Node server is not deployed.
