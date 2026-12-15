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
  `?relay=` (empty) clears it.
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
- Song downloads (`newgrounds.com/audio/download/<id>` refuses non-browsers): try `getGJSongInfo` field 10, then a
  link rebuilt from the title on `audio.ngfiles.com` (ids ≥ 469775, first 26 cleaned chars), then the
  `geometrydashcontent.b-cdn.net/songs/<id>.mp3` mirror.
- Responses are streamed (zip files from Drive can be 275 MB). worker.mjs no longer forwards `Content-Length`
  (bodies may have been decompressed).

### Known limitation — don't burn time rediscovering it
GD's servers **do not answer the game's real requests when they come from a hosting provider** (Cloudflare
Workers/Pages get a Cloudflare block page; Vercel requests that carry the game's device id stall ~10 s and return
`-1`, past the game's 5 s limit). This was tested with an existing save and with a brand-new save. Simple test
requests without a device id do succeed from Vercel, which is misleading. Requests from a home connection (the
Rust relay on the player's PC) work normally.

What works through the hosted relays: song downloads, Google Drive links. What needs a home connection: daily
level, level search, account, rewards, comments, etc.

Do **not** "fix" this by spoofing device ids, faking the client, or routing through anonymizing/residential
proxies to disguise where requests come from. `api/relay.mjs` contains an optional Webshare upstream-proxy mode
(`WEBSHARE_API_KEY`, `WEBSHARE_PLAN_ID` Vercel env vars) added by the repo owner; if those vars are unset it
connects directly. Never commit API keys or proxy credentials; they belong only in Vercel env vars.

---

## 5. Page text, fonts, UI

- The page stores its UI text scrambled and draws it with its own `ScSans` font. Plain text you add renders as
  garbage unless the element (or an ancestor) has `data-noscramble`, or lives in a shadow root that uses
  `font-family: ScSans` (that's what `gd_local.js` does). Only the regular weight exists (sc-500/sc-600 files are
  missing upstream), so force `font-weight: 400`.
- The Tab menu is built as an HTML string in `index.html` (`menu.innerHTML = ...`), buttons use `data-action`;
  the click handler branches on `action`. Settings that need a restart use `reloadWithParameter(name, value)`
  (it saves first).
- Loading tips are an array of `{text: ...}` objects in `index.html`. Ale7208 tips and the "Report bug" button
  were removed on purpose; the credit tip is "Port by Bog. Modded by Megapixel."

---

## 6. URL parameters

| Param | Effect |
|---|---|
| `?mute` | No audio at all (every AudioContext stays suspended). **Always use this when testing.** |
| `?debug` | Keep console logging (the game's `[http] start/done/fail id=` lines are useful). |
| `?perf` | FPS overlay + 20 s benchmark button. |
| `?res=vlow\|low\|med\|high\|<0.25–1>` | Render size: 960×540 / 1280×720 / 1440×810 / 1920×1080. ≤4 GB RAM defaults to low. Also in the Tab menu. |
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
