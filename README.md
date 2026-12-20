# SystemYA

A restoration of the May 26, 2022 SystemYA interface, built with
[Astro](https://astro.build/) and TypeScript, using the original recovered
homepage, grid SVGs, stylesheet and typography. Repository:
`Fracital/SystemYA`.

The site is <https://systemya.fracit.al>. It is static: the edge serves the
files and proxies Holt chat, the Holy Unblocker games SDK and Fracital Accounts
sign-in. The website2 and Fracital sources are kept as reference code, not run
as a Node server.

## Quickstart with holyWisp (recommended)

Install the unified `holywisp` CLI (Linux, macOS, Windows). It checks for updates automatically before launching (`HOLYWISP_NO_AUTO_UPDATE=1` disables it):

```sh
# Linux / macOS
curl -fsSL https://raw.githubusercontent.com/Fracital/holyWisp/master/install.sh | sh
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/Fracital/holyWisp/master/install.ps1 | iex
```

Clone, install, and build under `holywisp`:

```sh
git clone --recurse-submodules https://github.com/Fracital/SystemYA.git
cd SystemYA
holywisp install
holywisp run build
```

## Quickstart: host it on a Debian server (legacy npm)

You need a Debian 12 or 13 server with a public IP, and a domain whose DNS
`A` record points at that IP. Open ports 22, 80 and 443 in the server's
firewall, then run every command below on the server over SSH.

The site and its browser page (`/?2`, which uses Fracital's public relay)
work on any host. Chat, the games catalog and sign-in go through the edge
proxies in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), so on your own server
those pages load but stay empty.

### 1. Install Node.js from NodeSource

```bash
sudo apt update
sudo apt install -y curl git
curl -fsSL https://deb.nodesource.com/setup_26.x | sudo bash -
sudo apt install -y nodejs
node -v
```

`node -v` should print `v26` or newer. Other versions are listed at
<https://nodesource.com/products/distributions>.

### 2. Clone and build

```bash
git clone --recurse-submodules https://github.com/Fracital/SystemYA.git
cd SystemYA
npm ci
npm run build
```

`--recurse-submodules` fetches `vendor/powermouse`, the browser page's UI.
SystemYA needs no `.env`.

### 3. Run it with PM2

```bash
sudo npm install -g pm2
pm2 serve dist 4321 --name systemya --spa
pm2 save
pm2 startup
```

`pm2 startup` prints one `sudo env PATH=...` line. Copy it, run it, then run
`pm2 save` again. PM2's static server now serves `dist/` on port 4321 and
comes back after a reboot. `--spa` answers unknown paths with `index.html`,
as the production edge does. `pm2 logs systemya` shows its output.

Do not use `npm start` here: it runs `astro preview`, which answers only
requests for `localhost`, so every request through Caddy gets "Blocked
request". Keep port 4321 closed in the firewall; Caddy reaches it locally.

After a `git pull`, run
`git submodule update --init && npm ci && npm run build && pm2 restart systemya`.

### 4. Put Caddy in front for HTTPS

Caddy gets a Let's Encrypt certificate by itself and renews it.

```bash
sudo apt install -y caddy
sudo nano /etc/caddy/Caddyfile
```

Replace the whole file with this, using your own domain:

```caddyfile
systemya.example.com {
	reverse_proxy 127.0.0.1:4321
}
```

```bash
sudo systemctl reload caddy
```

Open `https://systemya.example.com`.

### Alternative: nginx and certbot

Save this as `/etc/nginx/sites-available/systemya`:

```nginx
server {
	listen 80;
	server_name systemya.example.com;

	location / {
		proxy_pass http://127.0.0.1:4321;
		proxy_http_version 1.1;
		proxy_set_header Upgrade $http_upgrade;
		proxy_set_header Connection "upgrade";
		proxy_set_header Host $host;
		proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto $scheme;
	}
}
```

```bash
sudo apt install -y nginx certbot python3-certbot-nginx
sudo ln -s /etc/nginx/sites-available/systemya /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d systemya.example.com
```

certbot adds the HTTPS server block and renews the certificate on a timer.
The `Upgrade` and `Connection` headers pass WebSockets through, the same
config shape as Fracital's and Holy Unblocker's.

## Development

Requires Node.js 22.22.1+ for local source work. CI uses Node 26.

```bash
npm ci
npm run verify
npm run dev
```

Run `npm run build` to produce the static site in `dist/`, or
`npm run preview` to view the build locally. Local servers have none of the
edge's proxies, so chat, the games catalog and sign-in only work on the
deployed site.

## Frontend

The pages are the 2022 SystemYA pages plus chat, accounts and the browser
page. Each is a number on `/`, listed in the route book
(`src/systemya/routes.ts`), so no address names a page:

| Address | Page                                                                  |
| ------- | --------------------------------------------------------------------- |
| `/`     | Homepage and historical search interface                              |
| `/?1`   | Theatre: the Holy Unblocker games catalog in the 2022 Theatre drawers |
| `/?2`   | Browser page                                                          |
| `/?3`   | Holt chat embedded from `/room/`                                      |
| `/?4`   | Support                                                               |
| `/?5`   | Contact                                                               |
| `/?6`   | Privacy                                                               |
| `/?7`   | Fracital Accounts                                                     |
| `/?8`   | Insta-Proxy, recovered from the 2022 bundle                           |

Numbers only grow: a new page takes the next one, and a removed page's number
is retired, never reused. The old paths (`/theatre.html`, `/account/`, `/app/`
and the rest) still load and turn into their number. See "Routes" in
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for how pages are served and how to
add one.

Astro's `ClientRouter` handles navigation; `src/systemya/router.ts` feeds it
pages from the book without fetching them. The historical captures are kept
under `archive/` and `src/systemya/snapshots/`. Routes, edge proxies, sign-in
and deployment are described in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Commands

| Command                    | Description                                                        |
| -------------------------- | ------------------------------------------------------------------ |
| `npm run dev`              | Astro static frontend development server                           |
| `npm run build`            | Prepare STomp files, type-check, build static Astro, verify output |
| `npm run preview`          | Preview generated static files                                     |
| `npm run check`            | Astro diagnostics                                                  |
| `npm run verify`           | Structural and archive integrity checks, plus tests                |
| `npm run verify:static`    | Audit a completed `dist/` directory                                |
| `npm run verify:deploy`    | Run the static deployment contract test suite                      |
| `npm run prepare:stomp`    | Copy the browser UI and its runtime under stamped names            |
| `npm run build:sdk`        | Build website2's SDK tooling, not required for static production   |
| `npm run build:obfuscated` | Optional Vite client-chunk obfuscated build                        |
| `npm run games`            | Original website2 game-data utility                                |
| `npm run thumbnails`       | Original website2 thumbnail utility                                |
| `npm run fetch-adblock`    | Original website2 adblock utility                                  |
| `npm run fetch-cloaks`     | Original website2 cloak utility                                    |
| `npm run seed`             | Original website2 database seeder, legacy-only                     |
| `npm run audit:media`      | Audit recovered historical media                                   |
| `npm run recover:media`    | Attempt asset recovery from Wayback                                |

## CI and deployment

`ci.yml` checks pull requests and branch pushes. `deploy.yml` builds `main`
and rsyncs `dist/` to the edge. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Source structure

```text
SystemYA/
  .github/workflows/     CI and static deployment workflows
  archive/               Immutable captured 2022 pages and Webcrack output
  public/static/media/   Recovered historical sprite, SVGs and fonts
  public/systemya-2022/  Original CSS, favicon and supporting fonts
  src/pages/             Astro static pages
  src/fracital/          Fracital Accounts client
  src/systemya/          Historical snapshots and TypeScript behavior
  sdk/                   Website2 Games SDK source and build scripts
  scripts/               Website2 utilities and SystemYA verification
  legacy/website2/       Server-only routes and middleware, not deployed
  tests/                 Regression and deploy-contract tests
  docs/DEPLOYMENT.md     Edge, SSH, rsync and integration contract
  docs/RECOVERY.md       Provenance of the recovered pages, media and scripts
```

## Rules and licensing

Contributor rules are in [AGENTS.md](AGENTS.md).

Original SystemYA code is under [ISC](LICENSE-SYSTEMYA), copyright 2026
David Reed. Website2 code retains its upstream license in [LICENSE](LICENSE).
Third-party assets, fonts, archived material and dependencies retain their
respective licensing requirements.
