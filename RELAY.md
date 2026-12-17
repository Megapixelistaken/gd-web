# Online play: run your own relay

Browsers can't talk to Geometry Dash's servers directly, so the page needs a relay. The shared relays the web port
uses are blocked by GD's servers (403 / 429), so online play needs one you run yourself: `gd-relay`.

It only forwards Geometry Dash servers (boomlings.com, GD's CDNs, Newgrounds audio), so it isn't an open proxy.
Newgrounds song downloads are resolved through GD's own song server, the same way the game does.

## 1. Build and start it

```
cd gd-relay
cargo build --release
./target/release/gd-relay                     # listens on http://127.0.0.1:8790 (this computer only)
./target/release/gd-relay --listen 0.0.0.0:8790   # also reachable from other devices on your network
```

## 2. Point the site at it

Either edit `relay.js` before uploading the site:

```
window.GD_RELAY = "http://127.0.0.1:8790";
```

or open the site once with `?relay=` and the browser remembers it:

```
https://you.github.io/your-site/?relay=http://127.0.0.1:8790
```

`?relay=` with nothing after it switches back to the web port's own relays.

## Easiest: your own copy on Vercel (free)

The page recommends this when the game first opens. Deploy a copy of this repository on Vercel (the notice's
"Deploy on Vercel" button opens Vercel's clone page for it), then paste the address Vercel gives you into
Tools (Shift+Tab) > Online and press Save relay. A bare `https://<name>.vercel.app` is turned into
`https://<name>.vercel.app/api/relay`. The page checks the relay answers before saving it, and "Use shared" goes
back to the built-in relays. A relay only you use isn't slowed down by everyone else's requests, and score updates
are sent through it (the shared relays don't send them).

## Where the relay can run

- **On the same computer as the browser** (`http://127.0.0.1:8790`): works from an https site such as GitHub Pages,
  because browsers treat localhost as safe. Chrome may ask once to allow the site to reach local network devices.
- **On another machine** (a home server, a VPS): an https site can only call an https relay, so put it behind
  HTTPS (for example a reverse proxy like Caddy, or a tunnel) and use that https address.
- Not on Cloudflare Workers or other shared cloud IPs: GD's Cloudflare blocks those, which is why the web port's
  relays fail.

## The hosted site's built-in relays

The site on Cloudflare Pages uses two hosted relays by default, so online play works with nothing running on your PC:

- GD's own servers (levels, searches, the daily level, accounts) go to `https://gd-web-chi.vercel.app/api/relay`
  (`api/relay.mjs`, a Vercel Function deployed from the gd-web repo). GD's servers refuse requests from Cloudflare,
  which is why this one is on Vercel.
- Short links (tinyurl.com, bit.ly, ...) for game files are looked up with `/?resolve=` on the site's own relay: only
  where they point, never the file.
- Song downloads and Google Drive links go to the site's own `/relay` (`pages-root/functions/relay`, a Cloudflare
  Pages Function). Its song-info lookup (`getGJSongInfo`, which gives the song's audio link) goes to the Vercel relay,
  since GD's servers refuse Cloudflare; the audio itself is fetched from Cloudflare.

Both run `gd-relay-worker/worker.mjs`, the same rules as the Rust `gd-relay`. `?relay=<address>` sends everything to
your own relay instead; `?relay=` (empty) goes back to the built-in ones.

To publish the site and its Cloudflare relay: `cd pages-root && npx wrangler pages deploy ../webport-site --project-name gd-webport --branch main`.
The Vercel relay updates on every push to the gd-web repo.

### Optional Webshare upstream proxies (Vercel only)

The Vercel relay can optionally send upstream Geometry Dash requests through your Webshare HTTP proxy list.
Configure these Vercel Environment Variables:

- `WEBSHARE_API_KEY`: an API key created in your Webshare dashboard.
- `WEBSHARE_PLAN_ID`: optional; set this to the plan ID if you need to select a specific proxy plan.

The relay calls Webshare's authenticated Proxy List API using `Authorization: Token ...`, reads the paginated JSON response in direct mode, and caches the proxy entries for five minutes. It rotates between the returned proxies for upstream requests. The API key must remain in Vercel environment variables; never commit it or put it in browser code.

Remove the old `WEBSHARE_PROXY_LIST_URL` variable after configuring the new variables. Redeploy after changing environment variables. If `WEBSHARE_API_KEY` is not set, the relay uses its normal direct connection.

Webshare API reference: https://apidocs.webshare.io/proxy-list/list
