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

  // GD's hosted servers block/slow down cloud-hosted relays. Prefer the relay running
  // on the player's own computer for Boomlings/RobTop requests. The game aborts
  // requests after 5 seconds, so keep the local health check short.
  var localRelay = 'http://127.0.0.1:8790';
  var localRelayAvailable = false;
  var localRelayCheckedAt = 0;
  var localRelayCheck = null;

  function checkLocalRelay() {
    if (localRelayAvailable) return Promise.resolve(true);
    if (localRelayCheck) return localRelayCheck;
    if (Date.now() - localRelayCheckedAt < 1500) return Promise.resolve(false);

    localRelayCheckedAt = Date.now();
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 650);
    localRelayCheck = prev(localRelay + '/', {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      signal: controller.signal
    }).then(function (response) {
      localRelayAvailable = response.ok;
      if (localRelayAvailable) console.log('[gd-relay] local relay detected; GD server requests will use ' + localRelay);
      return localRelayAvailable;
    }).catch(function () {
      localRelayAvailable = false;
      return false;
    }).finally(function () {
      clearTimeout(timer);
      localRelayCheck = null;
    });
    return localRelayCheck;
  }
  window.fetch = function (input, init) {
    var u = typeof input === 'string' ? input : (input && input.url) || '';
    var t = target(u);
    if (!t) return prev.apply(this, arguments);

    // Explicit ?relay=... remains authoritative. Otherwise use localhost for
    // Boomlings/RobTop when the player's own relay is running; hosted relays are
    // retained for songs, Drive and as a fallback when localhost is unavailable.
    var useLocal = !own && cloudflareRefused(t);
    if (!useLocal) {
      var via = relayFor(t);
      return via ? prev(via + '?url=' + encodeURIComponent(t), init) : prev.apply(this, arguments);
    }

    return checkLocalRelay().then(function (available) {
      if (init && init.signal && init.signal.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      var via = available ? localRelay : (gdRelay || relay);
      if (!via) return prev.apply(window, [input, init]);
      return prev(via + '?url=' + encodeURIComponent(t), init);
    });
  };
  window.__gdRelay = relay;
  console.log('[gd-relay] online requests go through ' + relay);
})();
