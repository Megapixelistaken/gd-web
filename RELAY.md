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
- Song downloads and Google Drive links go to the site's own `/relay` (`pages-root/functions/relay`, a Cloudflare
  Pages Function).

Both run `gd-relay-worker/worker.mjs`, the same rules as the Rust `gd-relay`. `?relay=<address>` sends everything to
your own relay instead; `?relay=` (empty) goes back to the built-in ones.

To publish the site and its Cloudflare relay: `cd pages-root && npx wrangler pages deploy ../webport-site --project-name gd-webport --branch main`.
The Vercel relay updates on every push to the gd-web repo.

### Optional Webshare upstream proxies (Vercel only)

The Vercel relay can optionally send its upstream Geometry Dash requests through your Webshare HTTP proxy list.
In the Vercel project settings, add an Environment Variable named `WEBSHARE_PROXY_LIST_URL` and set its value to
Webshare's private proxy-list download URL. Keep this value private; do not commit it to Git or put it in browser code.
Redeploy after adding or changing the variable. If it is not set, the Vercel relay uses its normal direct connection.
The relay refreshes the list periodically and rotates between listed proxies. The downloaded list must use
Webshare's documented `ip:port:username:password` format.
