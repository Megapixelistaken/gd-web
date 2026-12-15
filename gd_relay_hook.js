/* Sends the game's server requests straight to your relay (gd-relay) when one is set, instead of the web
 * port's shared relays, which GD's servers block. Loaded last so it sees every request first. */
(function () {
  'use strict';
  var relay = '', own = false;
  try {
    var q = new URLSearchParams(location.search).get('relay');
    if (q !== null) { if (q) localStorage.setItem('gdRelay', q); else localStorage.removeItem('gdRelay'); }
    own = !!localStorage.getItem('gdRelay');
    relay = localStorage.getItem('gdRelay') || window.GD_RELAY || '';
  } catch (e) { relay = window.GD_RELAY || ''; }
  if (!relay) return;
  relay = relay.replace(/\/+$/, '');
  var relayHost;
  try { relayHost = new URL(relay).hostname; } catch (e) { console.warn('[gd-relay] not a valid address: ' + relay); return; }
  // the page's own proxy layer leaves requests to these hosts alone
  if (Array.isArray(window.__gdProxyPass)) window.__gdProxyPass.push(relayHost);
  function gdHost(h) {
    h = h.toLowerCase();
    var under = function (d) { return h === d || h.slice(-d.length - 1) === '.' + d; };
    return under('boomlings.com') || under('robtopgames.org') || under('ngfiles.com') || under('newgrounds.com') ||
      h === 'geometrydashfiles.b-cdn.net' || h === 'geometrydashcontent.b-cdn.net';
  }
  // GD's own servers: they refuse requests from Cloudflare
  function cloudflareRefused(t) {
    try { var h = new URL(t).hostname.toLowerCase(); } catch (e) { return false; }
    return /(^|\.)(boomlings\.com|robtopgames\.org)$/.test(h);
  }
  function target(u) {
    var k = '/__proxy?url=', i = u.indexOf(k), t = null;
    if (i >= 0) { var s = u.slice(i + k.length); try { t = decodeURIComponent(s); } catch (e) { t = s; } }
    else if (/^https?:\/\//i.test(u)) { try { if (gdHost(new URL(u).hostname)) t = u; } catch (e) {} }
    return t;
  }
  // the default relay runs on Cloudflare, which GD's own servers refuse: those go to the one on Vercel
  var gdRelay = (window.GD_RELAY_GD || '').replace(/\/+$/, '');
  try { if (gdRelay && Array.isArray(window.__gdProxyPass)) window.__gdProxyPass.push(new URL(gdRelay).hostname); } catch (e) {}
  function relayFor(t) {
    if (!own && cloudflareRefused(t)) return gdRelay || null;
    return relay;
  }
  var prev = window.fetch;
  window.fetch = function (input, init) {
    var u = typeof input === 'string' ? input : (input && input.url) || '';
    var t = target(u);
    var via = t && relayFor(t);
    if (!via) return prev.apply(this, arguments);
    return prev(via + '?url=' + encodeURIComponent(t), init);
  };
  window.__gdRelay = relay;
  console.log('[gd-relay] online requests go through ' + relay);
})();
