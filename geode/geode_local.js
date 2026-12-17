/* Geode mode: run the Geode web port (Ale7208/Geode-Webport, pinned in geode/index.html) on the player's own game.
 * The runtime, Geode and its mods come from that repository. Everything that ships with Geometry Dash comes from the
 * player's copy that gd_local.js keeps in this browser:
 *   - game/resources/<file>.<n> requests are answered from local-data-v1.bin (the normal game's stored data)
 *   - image.bin (the runtime's memory image) is rebuilt from geode/image-template.bin.gz, which has the Steam
 *     program files zeroed, plus those files from geode-steam-v1.bin, loaded and relocated like Windows does
 *     (tools/geode_pack.py made the template and checks this rebuild is exact).
 * Nothing from the game is fetched from anywhere else; such a request is refused.
 * The runtime's network (GD_SERVER, "net/") is answered here too, by geode/netstack.js. */
(function () {
  'use strict';
  var realFetch = globalThis.fetch.bind(globalThis), te = new TextEncoder();
  // ?mute or the main page's Tools > Mute all sound: everything the game plays goes through a silent gain node
  var muted = /[?&]mute(?:[=&]|$)/.test(location.search);
  try { muted = muted || localStorage.getItem('gdMute') === '1'; } catch (e) {}
  if (muted && globalThis.BaseAudioContext) {
    var dest = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'destination');
    var silent = new WeakMap();
    Object.defineProperty(BaseAudioContext.prototype, 'destination', {configurable: true, get: function () {
      var real = dest.get.call(this);
      if (!silent.has(this)) { var g = this.createGain(); g.gain.value = 0; g.connect(real); silent.set(this, g); }
      return silent.get(this);
    }});
  }
  var SITE = location.origin + '/';
  var ALIAS = {'resources\\shop3.mp3': 'resources\\shop3.ogg', 'resources\\shop5.mp3': 'resources\\shop5.ogg'};
  var FROM_REPO = /^geode\\/;   // Geode's own files
  var CA_FILE = 'resources\\port-cacert.pem';   // the game's list of trusted CAs: answered with geode/netstack.js's own
  var NET = new URL('net/', location.href).href;   // GD_SERVER in geode/index.html: answered here, by geode/netstack.js
  GDNet.fetch = realFetch;
  var chunk = 1048576, data = null;

  function log(msg) { console.log('[geode-local] ' + msg); }

  async function opfsFile(name) {
    try { return await (await (await navigator.storage.getDirectory()).getFileHandle(name)).getFile(); }
    catch (e) { return null; }
  }
  // the player's stored game, as File slices (never read whole)
  async function openData() {
    var list = await (await realFetch(SITE + 'local_files.json', {cache: 'no-cache'})).json();
    var file = await opfsFile('local-data-v1.bin'), steam = await GDLocal.steamFiles();
    if (!file || file.size !== list.size || !steam) {
      await GDLocal.loadData(list.size, function () {}, {steam: true});   // shows the folder picker
      file = await opfsFile('local-data-v1.bin'); steam = await GDLocal.steamFiles();
    }
    var files = new Map();
    list.files.forEach(function (f) {
      if (!/^\/Resources\//.test(f.n) || f.pe) return;
      files.set('resources\\' + f.n.slice(11).replace(/\//g, '\\').toLowerCase(), {o: f.o, s: f.s});
    });
    var steamFiles = new Map();
    Object.keys(steam.index.files).forEach(function (k) { steamFiles.set(k.toLowerCase(), steam.index.files[k]); });
    return {file: file, files: files, steam: steam.file, steamIndex: steam.index.files, steamFiles: steamFiles};
  }
  var ready = null;
  function ensure() { return ready || (ready = openData().then(function (d) { data = d; return d; })); }

  function b64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }

  async function imageURL() {
    var d = await ensure();
    var meta = await (await realFetch(SITE + 'geode/image-steam.json', {cache: 'no-cache'})).json();
    var r = await realFetch(SITE + 'geode/image-template.bin.gz');
    if (!r.ok) throw new Error('geode/image-template.bin.gz: HTTP ' + r.status);
    var packed = new Uint8Array(await r.arrayBuffer());
    var img = packed[0] === 0x1f && packed[1] === 0x8b
      ? new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
      : packed;
    if (img.length !== meta.size) throw new Error('The Geode image template has the wrong size.');
    for (var i = 0; i < meta.modules.length; i++) {
      var m = meta.modules[i], at = d.steamIndex[m.file];
      if (!at) throw new Error(m.file + ' is missing from the stored game files.');
      var raw = new Uint8Array(await d.steam.slice(at.o, at.o + at.s).arrayBuffer());
      var mapped = GDLocal.mapPE(raw, m.base);
      m.patch.forEach(function (p) { mapped.set(b64(p[1]), p[0]); });
      img.set(mapped, m.offset);
    }
    var sum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', img)), function (v) { return v.toString(16).padStart(2, '0'); }).join('');
    if (sum !== meta.sha256) throw new Error('The rebuilt Geode image does not match (your game files may be a different version).');
    log('image rebuilt from your game files');
    // Geode's curl trusts only the CA bundle inside Geode.dll; put this page's CA (geode/netstack.js) in its first slot
    if (meta.ca_slot) {
      var ca = te.encode(await GDNet.caPem()), at = meta.ca_slot[0], room = meta.ca_slot[1];
      if (ca.length > room) throw new Error('The Geode CA does not fit in its slot.');
      img.fill(10, at, at + room);
      img.set(ca, at);
    }
    return URL.createObjectURL(new Blob([img]));
  }

  function respond(blob, type) { return new Response(blob, {status: 200, headers: {'Content-Type': type || 'application/octet-stream'}}); }

  globalThis.fetch = async function (input, init) {
    var url = input instanceof Request ? input.url : String(input);
    var m = /\/game\/([^?#]+?)\.(\d+)(?:[?#]|$)/.exec(url);
    if (m && url.indexOf(SITE) !== 0) {
      var key = m[1].split('/').map(decodeURIComponent).join('\\').toLowerCase(), b = +m[2];
      if (FROM_REPO.test(key)) return realFetch(input, init);
      if (key === CA_FILE) {
        var ca = te.encode(await GDNet.caPem());
        return respond(new Blob([ca.subarray(Math.min(ca.length, b * chunk), Math.min(ca.length, (b + 1) * chunk))]));
      }
      var d = await ensure(), f = d.files.get(ALIAS[key] || key), src = d.file;
      if (!f && d.steamFiles.has(key)) { f = d.steamFiles.get(key); src = d.steam; }
      if (!f) { log('not in your game files, refused: ' + key); return new Response('', {status: 404}); }
      var start = Math.min(f.s, b * chunk), end = Math.min(f.s, start + chunk);
      return respond(src.slice(f.o + start, f.o + end));
    }
    if (/\/manifest\.json(?:[?#]|$)/.test(url) && url.indexOf(SITE) !== 0) {
      var res = await realFetch(input, init), man = await res.json(), dd = await ensure();
      chunk = man.chunk || chunk;
      Object.keys(ALIAS).forEach(function (k) { var f = dd.files.get(ALIAS[k]); if (f && man.files[k] !== undefined) man.files[k] = f.s; });
      man.files[CA_FILE] = te.encode(await GDNet.caPem()).length;
      return respond(JSON.stringify(man), 'application/json');
    }
    if (url.indexOf(NET) === 0) {
      var path = url.slice(NET.length).split(/[?#]/)[0];
      if (path === 'mods/status') return respond(JSON.stringify({jobs: []}), 'application/json');
      if (path === 'vnet') {
        var h = new Headers(init && init.headers);
        var r = await GDNet.exchange(h.get('X-Vnet-Host') || '', +h.get('X-Vnet-Port'), init && init.body ? new Uint8Array(init.body) : null);
        return new Response(r.body, {status: r.status});
      }
      return new Response('', {status: 404});
    }
    if (/\/split-assets\.json(?:[?#]|$)/.test(url)) {
      var sr = await realFetch(input, init), assets = await sr.json();
      return respond(JSON.stringify(assets.filter(function (a) { return !/(^|\/)image\.bin$/.test(a.url); })), 'application/json');
    }
    return realFetch(input, init);
  };

  window.GDGeode = {imageURL: imageURL, ready: ensure};
})();
