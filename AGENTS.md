# AGENTS.md — guide for AI agents (and people) editing this repo

This repo is a static website that runs **Geometry Dash 2.209 (Steam build 26002420)** in the browser, plus the
small "relay" servers the game needs for its online features. Read this whole file before changing anything:
several parts depend on each other in ways that are not obvious from any single file.

Credits: original web port by **Bog**; fixes and this version by **Megapixel**. Geometry Dash belongs to RobTop
Games; this is unofficial.

---

## 1. The big picture

```
 browser
 ├─ index.html ─────────── page, menus, loader, network layers (big file, mostly inline JS)
 │   ├─ gd_local.js ────── asks for the player's own game files, rebuilds data.bin, caches it (OPFS)
 │   ├─ payload/loader-*.gz  Emscripten JS glue for the game (gzip)
 │   ├─ payload/wasm-*.gz.0/.1  the game itself as WebAssembly (one gzip file split in two)
 │   ├─ relay.js ───────── which relay(s) to use by default
 │   └─ gd_relay_hook.js ─ last fetch() wrapper: sends GD/song requests to a relay
 │
 └─ online requests ──► relay ──► GD's servers (boomlings.com), Newgrounds / song CDNs, Google Drive
                         ├─ gd-relay/            Rust, runs on the player's own PC (works fully)
                         ├─ pages-root/functions Cloudflare Pages Function at <site>/relay
                         └─ api/relay.mjs        Vercel Function at <vercel>/api/relay
```

**No game files are in this repo.** The game's resources and program images come from the player's own Steam
copy, loaded in their browser (folder, .zip, or a link to a .zip). The only game-derived things shipped are the
WebAssembly translation of the game code (`payload/wasm-*`), its JS glue (`payload/loader-*`), and 4 small
mod-asset files in `extra/` (not RobTop's).

Live deployments:
- Cloudflare Pages project `gd-webport`: https://gd-webport-b95.pages.dev (site + `/relay`)
- Vercel project for this repo: https://gd-web-chi.vercel.app (site + `/api/relay`); it redeploys on every push to `main`.

---

## 2. Files

| Path | What it is |
|---|---|
| `index.html` | The whole page (~230 KB). Inline scripts: `?mute`, canvas sizing (`?res=`), logging, the WISP/proxy network layers, the Tab settings menu, the **asset loader actually used** (`compressedResponse`, `joinedParts`, `data()`), tips list, input. |
| `gd_assets.js` / `gd_assets.json` | A second copy of the asset loader (keep in sync with the inline one) and the manifest: wasm/loader urls, sizes, sha256, `wasm.parts`. |
| `gd_input.js` | Keyboard/mouse/touch mapping to the canvas. |
| `gd_local.js` | "Use your own copy" box: folder / zip / link / `?files=`. Verifies files, rebuilds the data, caches it. |
| `local_files.json` | List of the 9,005 files the game needs: name, offset in data.bin, size, SHA-256; PE images marked `pe`/`base`. |
| `payload/` | `loader-*.gz` and the game wasm split into `.gz.0` + `.gz.1` (Cloudflare refuses files > 25 MiB). |
| `extra/` | 4 jumpscare assets (Mega Hack mod files, not in the Steam install) appended to data.bin. |
| `ref/fondo_gd.jpg` | Loading-screen background. |
| `sw.js` | Service worker: caches only the page shell for offline start. |
| `reset.html` | Tools > Storage > Reset everything. Asks, then deletes everything the origin stores: service workers, Cache Storage, every IndexedDB database, all of OPFS (game files, Geode files), local/session storage, cookies. Runs on its own page so the game holds nothing open; a database or file another tab holds is reported as "still in use by another tab" with Try again. Keeps `?mute` on the way back, drops `?files=`. If you add a new kind of storage, make sure this page clears it. |
| `relay.js` | Sets `window.GD_RELAY` (default relay) and `window.GD_RELAY_GD` (relay for GD's own servers). |
| `gd_relay_hook.js` | Loaded **last**; wraps `window.fetch` and rewrites GD/song requests to go through a relay. |
| `gd-relay/` | Rust relay (std TcpListener + ureq). `cargo build --release`, run `target/release/gd-relay` (127.0.0.1:8790). |
| `gd-relay-worker/worker.mjs` | Same relay in JS: `createRelay(upstreamFetch)`; default export = `createRelay()` with global fetch. |
| `gd-relay-worker/wrangler.toml` | For deploying worker.mjs as a standalone Worker (currently not deployed, see §8). |
| `pages-root/functions/relay/index.js` | Cloudflare Pages Function wrapping worker.mjs at `<site>/relay`. |
| `api/relay.mjs` | Vercel Function at `/api/relay`; uses `createRelay(fetchUpstream)`, optional Webshare upstream proxies. |
| `package.json` | Only for Vercel (`type: module`, `undici` for ProxyAgent). The site itself has no build step. |
| `README.md`, `RELAY.md` | User-facing docs. Keep them in step with changes. |

---

## 3. How the game boots

1. `index.html` sizes the canvas (default 1920×1080; `?res=` changes it, see §6) **before** the engine starts —
   the engine reads `Module.canvas.width/height` once at boot.
2. The loader fetches `gd_assets.json`. An inline fetch wrapper (`WASM_URL`) only rewrites `wasm.url`; `wasm.parts`
   is kept.
3. **Game code:** `compressedResponse(m.wasm)` → `joinedParts()` streams `.gz.0` then `.gz.1` (each cached in
   Cache Storage `gdwasm-assets`), pipes the joined bytes through `DecompressionStream('gzip')`, and
   `WebAssembly.instantiateStreaming` compiles it. Splitting works because the parts are byte slices of one gzip
   file — never gzip the parts separately.
4. **Game data:** `data(url, expectedSize)` starts with `if (window.GDLocal) return GDLocal.loadData(...)`, so the
   data always comes from `gd_local.js`:
   - If OPFS (`navigator.storage.getDirectory()`) has `local-data-v1.bin` of the right size → use it.
   - Else show the picker (in a shadow root). Sources: **folder** (`webkitdirectory`), **zip** (own central-directory
     reader + `DecompressionStream('deflate-raw')`; store/deflate only, no zip64), **link** or `?files=<url>`
     (fetch → Blob → zip reader; Google Drive / Dropbox share links are rewritten by `directLink()`; if the host
     blocks CORS, it retries through `window.__gdRelay`).
   - `rootOf()` finds `GeometryDash.exe`; every file is checked against `local_files.json` (size + SHA-256, 4
     workers). Wrong version/modded files → clear error listing a few mismatches.
   - `mapPE(bytes, base)` rebuilds the 3 program images exactly as the game expects them: sections at their RVAs,
     base relocations applied (type 10 = 64-bit, type 3 = 32-bit). Bases: `GeometryDash.exe` 0x400000,
     `libcocos2d.dll` 0x10000000, `libExtensions.dll` 0x12000000.
   - The result (322,237,583 bytes) is written to OPFS. Cache Storage refuses entries this big; don't switch back.
   - `writeCredit()` writes "By Megapixel" into unused `.rdata` padding of the exe image (image offset 0x8FC1C0 →
     guest address 0xCFC1C0). The wasm was patched (one `i64.const`) to read the loading-screen credit from that
     address. If you change the wasm, this patch must be redone.
5. The Emscripten runtime starts (`window.__gdRuntimeReady` becomes true), saves load from IndexedDB.

**Guest memory layout** (useful when debugging the wasm): the exe image at 0x400000, libcocos2d at 0x10000000,
libExtensions at 0x12000000, wasm static data from 0x14800000, stack pointer starts at 0x154b82b0.

---

## 4. Online requests (read this before touching networking)

### How the game sends a request
The game calls `gd_http_start` in the loader glue, which does
`fetch('/__proxy?url=' + encodeURIComponent(target), {method, body: Uint8Array, signal})`.
**The game aborts any request with no response after 5 seconds** (it calls `gd_http_release`, which aborts).

### The layers, bottom to top (each wraps `window.fetch` / `XMLHttpRequest`)
1. `index.html` ~line 144: WISP transport (`doFetch`, `__gdWispFetch`) — the original port's tunnel via public WISP servers.
2. `index.html` ~lines 171–216: `__gdProxyBases` (public "boomlings" proxy workers), `__gdProxyTarget()`, account
   proxies, score-update handling. `__gdProxyPass` is a list of hostnames these layers leave alone.
3. `gd_relay_hook.js` (loaded last, so it sees requests first): if a relay is configured it turns
   `/__proxy?url=X` (and direct requests to GD hosts) into `<relay>?url=X` and pushes the relay host into
   `__gdProxyPass` so the lower layers don't touch it.

The original public proxies/WISP relays are effectively dead (429 / Cloudflare 403 / error 1005); in practice
online features need one of the relays below.

### Relay selection (`relay.js` + `gd_relay_hook.js`)
- `?relay=<address>` → stored in `localStorage.gdRelay`; then **everything** goes there (`own = true`).
  `?relay=` (empty) clears it. Tools > Online sets the same key: it adds `https://`, turns a bare `*.vercel.app`
  into `.../api/relay`, checks the relay answers (from its own origin, not the proxy layer), then saves and reloads.
- Otherwise defaults from `relay.js`: on localhost none; on Vercel `<origin>/api/relay`; elsewhere (Pages)
  `<origin>/relay`. Requests to `boomlings.com` / `robtopgames.org` go to `GD_RELAY_GD`
  (`https://gd-web-chi.vercel.app/api/relay`) because GD's servers refuse Cloudflare.
- The hook appends `?url=<encoded>` directly to the relay address (no extra `/`).

### Relay protocol (all three implementations)
- `GET|POST <relay>?url=<encoded target>`; `OPTIONS` → 204 with CORS (`Access-Control-Allow-Origin: *`,
  `Allow-Private-Network: true` so an https site may call `http://127.0.0.1`).
- Host allowlist: `boomlings.com`, `robtopgames.org`, `ngfiles.com`, `newgrounds.com` (and subdomains),
  `geometrydashfiles.b-cdn.net`, `geometrydashcontent.b-cdn.net`, `drive.google.com`,
  `drive.usercontent.google.com`, `*.googleusercontent.com`. Anything else → 403. Keep it that way: it must not
  become an open proxy.
- Sends an empty `User-Agent`. POST bodies pass through unchanged.
- Song downloads (`newgrounds.com/audio/download/<id>` refuses non-browsers, so it is never fetched): try
  `getGJSongInfo` field 10 (only if it is an https link on a song host), then a link rebuilt from the title on
  `audio.ngfiles.com` (ids ≥ 469775, first 26 cleaned chars), then the `geometrydashcontent.b-cdn.net/songs/<id>.mp3`
  mirror. The song-info lookup has a 2.5 s timeout so the mirror still answers inside the game's 5 s. On Cloudflare
  Pages, the lookup goes through the Vercel relay (`createRelay(fetch, {songInfoFetch})` in
  `pages-root/functions/relay/index.js`). No source → 404 `song <id> could not be downloaded from any source`.
- Responses are streamed (zip files from Drive can be 275 MB). worker.mjs no longer forwards `Content-Length`
  (bodies may have been decompressed).

### Script order (load-bearing)
`index.html` ends with `gd_main_network.js` (WISP + shared proxies), then `relay.js`, then `gd_relay_hook.js`. The
hook must be last so it sees requests first; if the relay can't be reached at all it hands the request to
`gd_main_network.js`. Without these two tags nothing reaches the relays: on 2026-12-16 the public WISP servers got
HTTP 403 from GD and the shared proxies were dead or CORS-blocked, so songs and online levels failed on both sites.

### Known limitation — don't burn time rediscovering it
**Re-tested 2026-12-16:** the Vercel relay answered `getGJDailyLevel`, `getGJLevels21` (with a device id) and
`getGJSongInfo` in about 1 s, the same as a home connection. Cloudflare is still refused. The notes below are from
earlier testing; re-check before relying on them.
**Device id (2026-12-16):** the stall is caused by the player's real `udid` coming from a hosted relay: the same
`downloadGJLevel22` request returned `-1` after 7 s with it and the level in 0.7 s without it. `worker.mjs` drops
`udid` from read-only GD endpoints (`READ_ONLY_GD`); writes and player-tied requests keep it and may still stall.
Chests and quests (`getGJRewards`, `getGJChallenges`) get a stand-in id derived from the real one (`STAND_IN` in
`worker.mjs`); the reply carries the id back, so the relay puts the real one in field 3 and re-signs it (XOR key +
SHA-1 salt per endpoint). GD tracks those chest/quest timers under the stand-in id.
GD's servers **do not answer the game's real requests when they come from a hosting provider** (Cloudflare
Workers/Pages get a Cloudflare block page; Vercel requests that carry the game's device id stall ~10 s and return
`-1`, past the game's 5 s limit). This was tested with an existing save and with a brand-new save. Simple test
requests without a device id do succeed from Vercel, which is misleading. Requests from a home connection (the
Rust relay on the player's PC) work normally.

What works through the hosted relays: song downloads, Google Drive links. What needs a home connection: daily
level, level search, account, rewards, comments, etc.

`api/relay.mjs` contains an optional Webshare upstream-proxy mode (`WEBSHARE_API_KEY`, `WEBSHARE_PLAN_ID` Vercel
env vars); if those vars are unset it connects directly. Never commit API keys or proxy credentials; they belong
only in Vercel env vars.

---

## 5. Page text, fonts, UI

- The page stores its UI text scrambled and draws it with its own `ScSans` font. Plain text you add renders as
  garbage unless the element (or an ancestor) has `data-noscramble`, or lives in a shadow root that uses
  `font-family: ScSans` (that's what `gd_local.js` does). Only the regular weight exists (sc-500/sc-600 files are
  missing upstream), so force `font-weight: 400`.
- The tools menu opens with **Shift+Tab** (plain Tab is left to the game, since mod menus usually use it). On phones, the round `Tab` button at the top left (`#gdTabBtn`) sends Shift+Tab to open and close it; turning the phone sideways makes the next tap enter fullscreen (`gd-landscape-fullscreen`). Both come from upstream. It is built as an HTML string in `index.html` (`menu.innerHTML = ...`), buttons use `data-action`;
  the click handler branches on `action`. Settings that need a restart use `reloadWithParameter(name, value)`
  (it saves first).
- The loading screen (`#gdLoad` in `index.html`) is plain text under `data-noscramble`, titles in `Lilita One`
  (`ref/fonts/`). Once the player's files are stored, the logo (`GJ_logo_001` from GJ_LaunchSheet-uhd) and
  the status line (goldFont-uhd) and the bar (slidergroove-uhd + sliderBar-uhd) are drawn from those files, never from anything in the repo. It shows one bar and a
  plain status (no separate download step); the step timings and cache
  events go to the log behind "Show logs". Errors written to `#errOverlay` while it is up are shown on it as a
  short message (`plainError()`) with Reload and Show logs. Keep the `window.gdLoad*` hooks working.
- Loading tips are an array of `{text: ...}` objects in `index.html`. Ale7208 tips and the "Report bug" button
  were removed on purpose; the credit tip is "Port by Bog. Modded by Megapixel."

---

## 6. URL parameters

| Param | Effect |
|---|---|
| `?mute` | No audio at all (every AudioContext stays suspended). **Always use this when testing.** Tools > Sound > Mute all sound does the same from `localStorage.gdMute = '1'` (Geode mode reads it too). |
| `?nonotice` | Don't show the first-run "Before you play" notice (otherwise shown once, after the first frame; `localStorage.gdNoticeSeen`). |
| `?debug` | Keep console logging (the game's `[http] start/done/fail id=` lines are useful). |
| `?perf` | FPS overlay + 20 s benchmark button. |
| `?res=vlow\|low\|med\|high\|<0.25–1>` | Render size: 960×540 / 1280×720 / 1440×810 / 1920×1080. ≤4 GB RAM defaults to low. Also in the tools menu (Shift+Tab). |
| `?files=<url>` | Load the game-files zip from a link with no clicks (first visit only; later visits use OPFS). |
| `?relay=<url>` | Use this relay for everything; remembered in localStorage. Empty value resets. |

---

## 7. Testing locally

```bash
python3 -m http.server 8765 --bind 127.0.0.1    # from the repo root
```
Open `http://localhost:8765/?mute`. For online features run the Rust relay
(`cd gd-relay && cargo build --release && ./target/release/gd-relay`) and add `&relay=http://127.0.0.1:8790`.

Things that will fool you:
- **Stale caches.** JS files can come from the HTTP cache; game parts from Cache Storage `gdwasm-assets`; game
  data from OPFS `local-data-v1.bin`; the shell from the service worker (`gd-shell-v1`). After changing loader
  code, clear the relevant one (`caches.delete('gdwasm-assets')`, OPFS `removeEntry('local-data-v1.bin')`,
  fetch the JS with `{cache:'reload'}`).
- `localhost` and `127.0.0.1` are different origins with separate saves/OPFS — handy for testing a fresh save.
- A browser can't read from `http://127.0.0.1` on an https site unless the server sends
  `Access-Control-Allow-Private-Network`; some embedded browsers block it entirely.
- A hidden/background tab throttles timers, which makes the game's 5 s network timeout fire spuriously and FPS
  numbers meaningless.
- Validate inline scripts after editing `index.html`:
  `node -e "const s=require('fs').readFileSync('index.html','utf8');const re=/<script>([\s\S]*?)<\/script>/g;let m;while((m=re.exec(s)))new Function(m[1]);console.log('ok')"`

---

## 8. Deploying

- **Vercel**: automatic on push to `main` (site + `api/relay.mjs`; env vars in the Vercel dashboard).
- **Cloudflare Pages** (`gd-webport`): deploy the site files with the Pages Function from `pages-root/`:
  ```bash
  cd pages-root
  npx wrangler pages deploy <folder with only the site files> --project-name gd-webport --branch main
  ```
  The deployed folder must not contain `.git`, `node_modules`, `gd-relay/target` or anything over 25 MiB.
  Use `pages deploy`, not `wrangler deploy`.
- An old Worker named `gd-web` (an early copy of the site) could not be deleted because the Cloudflare Workers API
  returned error 10013 for this account; delete it from the dashboard if it's still there. The standalone
  `gd-relay` Worker could not be deployed for the same reason, so the Cloudflare relay lives in Pages Functions.

---

## 9. Rules for changes

- Never add the player's game files (Resources, exe/dll, data.bin) to the repo or to a deployment.
- Never commit secrets (Webshare keys, proxy credentials, Cloudflare tokens). Env vars only.
- Keep the relay allowlist tight; never turn a relay into an open proxy.
- Keep `index.html`'s inline loader and `gd_assets.js` in sync when changing asset loading.
- If you change the wasm or the game version: regenerate `local_files.json`, redo the credit patch (§3), re-split
  the wasm into parts < 25 MiB, update `gd_assets.json` (url, size, compressedSize, sha256, parts).
- Test with `?mute`. Update `README.md` / `RELAY.md` when behavior changes.

---

## 10. Additional agent instructions (current implementation)

This section supplements the architecture notes above. If an older comment, README paragraph, issue, or previous conversation conflicts with the checked-in implementation, inspect the current code and treat the code as authoritative. Do not assume an earlier proposed design was deployed.

### 10.1 Repository identity and scope

- Main repository: `Megapixelistaken/gd-web`, default branch: `main`.
- This is a modified fork of the Geometry Dash Webport, not a clean rewrite.
- Preserve working upstream functionality and Megapixel-specific changes. Do not replace the project with a fresh upstream checkout or copy another Webport's networking wholesale.
- The main user-facing goal for custom songs is broad support for arbitrary valid Geometry Dash custom-song IDs, not a hard-coded fix for one Daily Level or one test ID.
- The currently used test case `892764` is “Sharks & modus - Prism”. It is a diagnostic test only; never special-case it in production code.
- Jukebox and Geode Webport are external projects/references, not dependencies of this repository. Do not add their code or runtime requirements unless a specific integration is designed and tested.

### 10.2 Important networking distinction

There are several different mechanisms in this repository. Keep their roles separate:

1. **Browser WISP transport** is implemented in the large inline script in `index.html`. It uses `LibcurlTransport.LibcurlClient` over configured WebSocket WISP endpoints to let the browser issue requests to hosts that normal browser fetch cannot reach.
2. **Legacy/shared HTTP proxy fallbacks** are also configured in `index.html`. They are not the same thing as WISP and may be unavailable, rate-limited, or blocked.
3. **`gd_relay_hook.js`** is loaded late and rewrites game requests to the configured HTTP relay. It wraps `window.fetch`; do not assume it is a raw TCP tunnel or that it automatically intercepts every browser API.
4. **`gd-relay-worker/worker.mjs`** is a fetch-based HTTP forwarding implementation used by Cloudflare Pages and Vercel. It accepts `GET|POST /?url=<encoded target>`, validates the target host, and streams the upstream response. It also answers `GET /?resolve=<short link>` with `{"location": ...}` for a fixed list of link shorteners (`shortLink()`: tinyurl.com, bit.ly, is.gd, ...): it reads only the redirect, never a file, so players can load their game files from a short link (`unshorten()` in `gd_local.js`). The file host itself must still allow the site in its CORS settings.
5. **`gd-relay/src/main.rs`** is a small Rust HTTP server listening on a TCP socket. Despite using TCP for its local listener, it is an HTTP request relay, not a generic TCP tunnel and not the same protocol as the Geode Webport relay.
6. **Geode Webport's relay** is an external implementation. Its design may be useful as a reference, but it is not currently wired into this repository. Do not describe the current `gd-relay` as the Geode relay.

A browser cannot open arbitrary raw TCP/TLS sockets. A normal HTTP relay can still make outbound HTTPS requests on the browser's behalf, provided its host/runtime can reach the upstream service. WISP and HTTP relay failures must be diagnosed separately.

### 10.3 Custom-song download flow

The intended generic Newgrounds custom-song flow is:

1. The game requests `https://www.newgrounds.com/audio/download/<song-id>`.
2. The request is routed through the active transport/relay.
3. The relay identifies the numeric song ID and requests Geometry Dash's song-info endpoint:
   `https://www.boomlings.com/database/getGJSongInfo.php`.
4. The POST body uses the game's song-info protocol:
   `songID=<id>&secret=Wmfd2893gb7`.
5. The response is a `~|~`-delimited key/value list. Field `10` is the preferred audio URL; field `2` is the song title used by a legacy filename fallback.
6. If no field-10 URL is available, the relay may try the existing title-derived `audio.ngfiles.com` URL for IDs where that naming convention applies (the current code gates this at ID 469775 and limits the cleaned title).
7. The existing `geometrydashcontent.b-cdn.net/songs/<id>.mp3` mirror is the final fallback.
8. The response body must be streamed back to the browser. Do not buffer large audio files or game-file archives unnecessarily.

Implementation locations:
- `gd-relay-worker/worker.mjs`: `songId()`, `songUrls()`, `songUrlAllowed()` and `fetchSong()`, shared by the hosted Pages and Vercel relay.
- `gd-relay/src/main.rs`: `newgrounds_song_id()`, `song_urls()` and `song_url_allowed()`, the local Rust equivalent.
- `index.html`: inline WISP/proxy logic and the browser-side Newgrounds resolver. This file contains historical and layered networking code; inspect the actual current definitions and wrapper order before changing it.
- `gd_relay_hook.js`: routes game requests to the configured relay.
- `api/ng-song.py`: separate Vercel endpoint that scrapes a Newgrounds listen page. It is not the authoritative relay path and has previously received HTTP 403 from Newgrounds. Do not make successful song support depend on this scraper or assume a 403 means the song ID is invalid.

Song-resolution requirements:
- Accept any valid numeric song ID in the supported range; do not hard-code the Daily Level, song title, author, or a single MP3 URL.
- Prefer the URL supplied by GD's song-info response. Do not fabricate a Newgrounds CDN filename when the metadata is available.
- Validate extracted URLs before requesting them. Keep requests limited to expected Newgrounds/NGFiles and Geometry Dash CDN hosts.
- Preserve the original response status, content type, and binary body where possible.
- Treat “metadata lookup failed” and “audio file download failed” as separate failure stages and log them separately.
- Never log full audio URLs if they contain signed query parameters. Log host/path and song ID only.
- An upstream HTTP 403, TLS error, connection error, missing field 10, invalid MP3 response, and browser autoplay restriction are different failure classes. Do not collapse them into “song does not exist”.
- A song playing in the official client is evidence that the ID is valid, but does not prove that a third-party hosting provider can access its metadata or audio CDN.

### 10.4 Hosting and relay constraints

- The current hosted relay split is intentional:
  - Cloudflare Pages Function at `/relay` uses `pages-root/functions/relay/index.js` and `gd-relay-worker/worker.mjs`.
  - Vercel Function at `/api/relay` uses `api/relay.mjs` and the same worker implementation with a custom upstream fetcher.
  - `relay.js` chooses the defaults; `gd_relay_hook.js` applies them.
- `api/relay.mjs` optionally uses Webshare through `WEBSHARE_API_KEY` and `WEBSHARE_PLAN_ID`. These are runtime environment variables only. Never put credentials in source, commits, logs, client-side JavaScript, or documentation examples.
- The Vercel project uses Node.js 20 or newer and `undici` (see `package.json`). Do not remove `undici` or replace its `ProxyAgent` with an incompatible dispatcher without testing on the deployed Node runtime.
- Cloudflare Worker/Pages, Vercel, and local/home-network connections have different outbound IPs and network policies. A successful request from one does not prove another can reach the same upstream.
- Geometry Dash's servers may block, throttle, or behave differently for cloud-hosted source IPs. The local Rust relay can work from a home connection even when hosted relays fail. Always test the exact upstream endpoint and request type from the intended host.
- PythonAnywhere free web apps are WSGI-hosted and should not be assumed to support a persistent raw TCP relay. A serverless function is also not a persistent TCP listener.
- If proposing a new host, verify its current support for persistent processes, outbound HTTPS/TCP, public HTTPS ingress, streaming responses, request-duration limits, and bandwidth before implementing a deployment.
- Never expose the Rust relay publicly without considering authentication, rate limits, abuse controls, and TLS. Its default bind address is localhost for a reason. Binding to `0.0.0.0` makes it reachable on network interfaces and must not be treated as a harmless deployment change.
- Keep the allowlist restrictive. Never turn any of the relay implementations into an arbitrary URL fetcher/open proxy. Validate the parsed URL and hostname, not just a substring of the raw URL.

### 10.5 Editing rules for the large frontend

- `index.html` is the largest and most sensitive file. It contains the game shell, loader, UI, and several generations of networking code. Search for all definitions and call sites before editing a function or wrapper.
- Several wrappers capture the previous `fetch`, `XMLHttpRequest.open`, or `XMLHttpRequest.send`. Load order is functional behavior. A wrapper added too early or too late can bypass another layer or cause recursive fetches.
- Preserve native fetch references such as `window.__gdNativeFetch` and any captured pre-wrapper functions. Do not casually replace them with the current `window.fetch`.
- Avoid adding a second competing resolver or another global fetch wrapper when an existing resolver can be fixed.
- Keep the game's original request URL and method semantics. Preserve POST bodies, headers required by the game, abort signals, redirects, response types, and binary responses.
- The game has a short network timeout (documented above as approximately five seconds). A relay that spends too long cycling through unavailable hosts may return too late even if the final upstream request would succeed. Prefer bounded retries, explicit per-stage timeouts, and clear failure logging.
- Do not retry non-idempotent POST requests blindly. Retry GETs only when safe and only for transport-level failures or explicitly retryable statuses.
- Avoid changing the asset-loading path while debugging online features. The game reaching the main menu proves the core assets loaded; WebGL and AudioContext warnings do not by themselves explain a failed song metadata request.
- If modifying asset loading, keep the inline implementation and `gd_assets.js` aligned as required above.

### 10.6 Security and privacy

- Treat all user-provided URLs and relay query parameters as untrusted input.
- Reject non-HTTPS upstream URLs unless a narrowly documented local-development case explicitly requires HTTP.
- Reject credentials embedded in target URLs, unexpected ports, malformed URLs, and hosts outside the allowlist.
- Protect against DNS/hostname tricks by validating the parsed hostname exactly or by a correct dot-boundary suffix check (for example, `host === domain || host.endsWith('.' + domain)`). Do not use `includes()` or `endsWith(domain)` without a dot boundary.
- Do not forward browser cookies, authorization headers, or arbitrary client headers to upstream hosts unless the feature explicitly requires them.
- Keep CORS behavior deliberate. CORS headers do not provide authentication and do not make a public relay safe from abuse.
- Do not expose relay credentials or upstream proxy credentials in error messages. Sanitize logs and errors returned to clients.
- Do not add arbitrary file upload, command execution, shell access, or unrestricted proxy functionality.

### 10.7 Test checklist

Before declaring a change complete, run the checks that apply to the files changed:

**Frontend / JavaScript**
- Parse every inline script in `index.html` (the existing check in §7 is a useful baseline).
- Run `node --check` on standalone `.js` / `.mjs` files where supported.
- Check that the intended scripts are loaded in the expected order, especially `relay.js` and `gd_relay_hook.js`.
- Test a clean page load and a reload with `?debug`; inspect both console and Network panel.
- For network changes, test GET and POST, binary audio responses, abort behavior, and the failure path when the relay is unavailable.

**Rust relay**
- From `gd-relay/`, run `cargo fmt --check` and `cargo check` (or `cargo build --release` for a release build).
- Start the relay locally and confirm that its health response is reachable at `http://127.0.0.1:8790/`.
- Confirm that an allowed Geometry Dash/Newgrounds host is accepted and an unrelated host is rejected with 403.
- Verify that large responses stream and that a failed upstream returns a controlled error.

**Hosted relay**
- Test `OPTIONS` preflight, a simple allowed GET, a POST to the song-info endpoint, and a song download request.
- Inspect Vercel/Cloudflare logs to distinguish incoming browser request, upstream request, upstream status, and response streaming.
- Test from the actual deployed environment; local success is not proof of hosted success.
- Verify that the relay still rejects disallowed hosts after any refactor.

**Game behavior**
- Confirm the page reaches the main menu before diagnosing in-game network behavior.
- Test online levels separately from custom songs; do not assume fixing one fixes the other.
- Test more than one custom song ID, including one that is not the Daily Level.
- Confirm audio playback after a user gesture (browser autoplay policy can prevent automatic playback).
- Re-test game boot after changing shared fetch/XHR wrappers.

If a check cannot be run, state that it was not run. Do not claim a deployment, browser test, or successful upstream request without evidence.

### 10.8 Debugging protocol

When investigating a report:
1. Identify whether the game reaches the main menu. If it does, do not treat unrelated asset-loader warnings as the primary issue.
2. Record the exact URL/route, HTTP method, response status, browser error, and whether the request was metadata or audio bytes.
3. Determine which layer handled it: browser native fetch, WISP, legacy proxy, `gd_relay_hook.js`, Cloudflare Pages relay, Vercel relay, or local Rust relay.
4. Test the upstream request from the same hosting environment, not from a different machine.
5. Separate transport failures (TLS/connectivity/timeouts) from upstream HTTP responses (403/429/5xx), protocol failures (unexpected body/fields), and browser playback failures.
6. Make the smallest change in the layer responsible. Preserve unrelated online-level, account, save, and asset-loading behavior.
7. Add enough diagnostics to identify the failing stage, but do not log secrets, cookies, authorization data, or signed media URLs.

### 10.9 Documentation maintenance

When a change alters deployment, query parameters, relay routing, song resolution, required environment variables, or user setup:
- Update `README.md` or `RELAY.md` as appropriate.
- Update this file if architecture, file responsibilities, safety constraints, or testing commands change.
- Keep comments accurate; remove obsolete comments rather than layering contradictory explanations.
- Clearly label experimental, unverified, or unavailable paths. Do not document a planned feature as if it is deployed.

---

## Geode mode (`geode/`)

`geode/index.html` runs the Geode web port (Ale7208/Geode-Webport, Geode 6 on GD 2.2091) on the player's own game.
It is generated: `python3 tools/geode_page.py <commit>` rewrites that repository's page at a pinned commit.

- The runtime (`gd.js`, `gd.wasm` parts), Geode and its mods load from that commit through jsDelivr (with
  raw.githack and raw.githubusercontent as fallbacks). Pinning matters: the template below only fits that build.
- Nothing that ships with Geometry Dash is hosted or downloaded. `geode/geode_local.js` answers the runtime's
  `game/resources/<file>.<n>` requests from `local-data-v1.bin` (the normal game's stored data) and refuses any
  game file it doesn't have. `shop3.mp3`/`shop5.mp3` (port transcodes) are answered with the Steam `.ogg`.
- The runtime's memory image (`image.bin`, 91 MB) is rebuilt in the browser: `geode/image-template.bin.gz` is
  that image with the 20 Steam program files zeroed (it holds Geode.dll, the mods and the MS runtime), and
  `geode/image-steam.json` says where each Steam file goes. The browser maps each file at guest base
  `0x10000000 + offset` with base relocations (`GDLocal.mapPE`), applies the tiny patch, and checks the SHA-256
  of the result. `tools/geode_pack.py IMAGE.BIN STEAM_FOLDER OUT` makes both files and verifies the rebuild.
- `gd_local.js` keeps the raw Steam program files in OPFS (`geode-steam-v1.bin` + `.json`) whenever the folder is
  picked, so one pick serves both modes. Players who picked before this ask once more (`loadData(.., {steam: true})`).
- Geode mode has its own saves. It is opened from the tools menu ("Play with Geode"). `?mute` works (a silent
  gain node in `geode_local.js`); `?vnetlog` logs the runtime's network messages.
- Online in Geode mode works without relay.py. The runtime makes raw sockets and sends their bytes to
  `fetch('<server>/vnet')`; `GD_SERVER` is `net/`, which `geode_local.js` answers with `geode/netstack.js`:
  - DNS (port 53) and DNS-over-HTTPS (cloudflare-dns.com, dns.google) give each allowed host a made-up address
    (198.18.x.y); other names get NXDOMAIN.
  - TLS 1.3 (port 443) is answered in the page with WebCrypto (X25519 or P-256, AES-128-GCM, ECDSA certificates).
    The CA is made fresh at every page load with a non-extractable key; only the game's own memory trusts it:
    GD's TLS reads `Resources/port-cacert.pem` (answered with that CA), and Geode's curl only trusts the CA bundle
    compiled into Geode.dll, so the page writes the CA over that bundle's first certificate (`ca_slot` in
    `image-steam.json`, found by `geode_pack.py`).
  - The HTTP/1.1 requests inside go through the relay (`gd-relay-worker/worker.mjs`): GD's hosts as before, plus
    `geodeAllowed()` (Geode's API, the bindings host, a few bundled mods' hosts, and GitHub only under `geode-sdk`).
    Connectivity checks (cloudflare.com, google.com) are answered in the page. The Vercel relay sends Geode hosts
    direct, not through the Webshare proxies.
  - `?vnetlog` logs requests; `GDNet.sessions()` and `GDNet.logs` in the console show the sockets.
  - `?server=<relay.py address>` still uses Ale7208's relay instead. Globed (UDP game servers) is not supported.
  - Installing new mods needs Ale7208's build server (it compiles mods for the browser); not available here.
- `tools/geode_net_test.cjs` drives `netstack.js` with Node's OpenSSL client (handshake, retry, certificate check):
  `node tools/geode_net_test.cjs geode/netstack.js`.
- Updating to a newer Geode build: download its `image.bin`, run `geode_pack.py` with a matching Steam copy,
  run `geode_page.py <new commit>`, commit the three generated files.
