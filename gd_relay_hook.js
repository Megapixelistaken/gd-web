/* Sends the game's server requests straight to your relay (gd-relay) when one is set, instead of the web
 * port's shared relays, which GD's servers block. Loaded last so it sees every request first. */
(function () {
  'use strict';
  var relay = '';
  try {
    var q = new URLSearchParams(location.search).get('relay');
    if (q !== null) { if (q) localStorage.setItem('gdRelay', q); else localStorage.removeItem('gdRelay'); }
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
  function target(u) {
    var k = '/__proxy?url=', i = u.indexOf(k);
    if (i >= 0) { var s = u.slice(i + k.length); try { return decodeURIComponent(s); } catch (e) { return s; } }
    if (/^https?:\/\//i.test(u)) { try { if (gdHost(new URL(u).hostname)) return u; } catch (e) {} }
    return null;
  }
  var prev = window.fetch;
  window.fetch = function (input, init) {
    var u = typeof input === 'string' ? input : (input && input.url) || '';
    var t = target(u);
    if (!t) return prev.apply(this, arguments);
    return prev(relay + '/?url=' + encodeURIComponent(t), init);
  };
  window.__gdRelay = relay;
  console.log('[gd-relay] online requests go through ' + relay);
})();
