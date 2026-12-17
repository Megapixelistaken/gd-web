/* Default relays.
   GD_RELAY: the site's own /relay (a Cloudflare Pages Function): song downloads and Google Drive links.
   GD_RELAY_GD: GD's own servers (levels, searches, accounts) refuse Cloudflare, so those go to the relay
   on Vercel (api/relay.mjs). ?relay=<address> (e.g. http://127.0.0.1:8790) sends everything to your own. */
(function () {
  var h = location.hostname, vercel = 'https://gd-web-chi.vercel.app/api/relay';
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(h)) { window.GD_RELAY = ''; return; }
  window.GD_RELAY = /\.vercel\.app$/.test(h) ? location.origin + '/api/relay' : location.origin + '/relay';
  window.GD_RELAY_GD = vercel;
})();
