/* Default relay: the site's own /relay (a Cloudflare Pages Function, see pages-root/functions/relay).
   Song downloads and Google Drive links work through it; GD's servers refuse requests that come from
   Cloudflare, so levels and accounts need your own relay (?relay=http://127.0.0.1:8790, see RELAY.md). */
window.GD_RELAY = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) ? "" : location.origin + "/relay";
