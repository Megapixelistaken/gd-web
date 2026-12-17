/* Builds the game's data from the player's own Geometry Dash install instead of downloading it.
 * The player picks their Steam "Geometry Dash" folder, or a .zip of it. Every file is checked against
 * local_files.json (sizes and SHA-256), the three program images are rebuilt from GeometryDash.exe,
 * libcocos2d.dll and libExtensions.dll the way Windows maps them, and the result is kept in the
 * browser's storage so the folder is only needed once per browser. Nothing is uploaded anywhere. */
(function () {
  'use strict';
  var KEY = 'local-data-v1.bin';

  function hex(buf) {
    return Array.from(new Uint8Array(buf), function (v) { return v.toString(16).padStart(2, '0'); }).join('');
  }
  async function sha256(bytes) { return hex(await crypto.subtle.digest('SHA-256', bytes)); }

  // ---- sources: a picked folder or a zip, both seen as "relative path -> bytes" ----
  function fromFolder(fileList) {
    var map = new Map();
    for (var i = 0; i < fileList.length; i++) {
      var f = fileList[i];
      map.set((f.webkitRelativePath || f.name).replace(/\\/g, '/'), f);
    }
    return {
      paths: function () { return Array.from(map.keys()); },
      read: async function (p) { return new Uint8Array(await map.get(p).arrayBuffer()); }
    };
  }
  async function fromZip(file) {
    // read the central directory (end record within the last 64 KiB + 22 bytes)
    var tailLen = Math.min(file.size, 65557);
    var tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
    var eocd = -1;
    for (var i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('That file is not a zip.');
    var count = tail.getUint16(eocd + 10, true);
    var cdSize = tail.getUint32(eocd + 12, true), cdOff = tail.getUint32(eocd + 16, true);
    if (cdOff === 0xffffffff || count === 0xffff) throw new Error('Zip64 archives are not supported; zip only the Geometry Dash folder.');
    var cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
    var dec = new TextDecoder();
    var map = new Map();
    for (var p = 0, k = 0; k < count; k++) {
      if (cd.getUint32(p, true) !== 0x02014b50) throw new Error('The zip is damaged.');
      var method = cd.getUint16(p + 10, true), csize = cd.getUint32(p + 20, true), usize = cd.getUint32(p + 24, true);
      var nlen = cd.getUint16(p + 28, true), xlen = cd.getUint16(p + 30, true), clen = cd.getUint16(p + 32, true);
      var local = cd.getUint32(p + 42, true);
      var name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nlen)).replace(/\\/g, '/');
      if (!name.endsWith('/')) map.set(name, {method: method, csize: csize, usize: usize, local: local});
      p += 46 + nlen + xlen + clen;
    }
    return {
      paths: function () { return Array.from(map.keys()); },
      read: async function (path) {
        var e = map.get(path);
        var lh = new DataView(await file.slice(e.local, e.local + 30).arrayBuffer());
        var start = e.local + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
        var blob = file.slice(start, start + e.csize);
        if (e.method === 0) return new Uint8Array(await blob.arrayBuffer());
        if (e.method !== 8) throw new Error(path + ' uses an unsupported zip compression.');
        var out = await new Response(blob.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
        return new Uint8Array(out);
      }
    };
  }

  // find the folder that holds GeometryDash.exe and Resources/
  function rootOf(src) {
    var exe = src.paths().find(function (p) { return /(^|\/)GeometryDash\.exe$/i.test(p); });
    if (!exe) throw new Error('GeometryDash.exe was not found. Pick the "Geometry Dash" folder from Steam (Manage > Browse local files).');
    return exe.slice(0, exe.length - 'GeometryDash.exe'.length);
  }

  // map a PE file the way Windows loads it at `newBase` (sections at their RVAs, base relocations applied)
  function mapPE(b, newBase) {
    var v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    var pe = v.getUint32(0x3c, true), nsec = v.getUint16(pe + 6, true), optsz = v.getUint16(pe + 20, true), opt = pe + 24;
    var base = v.getBigUint64(opt + 24, true), sizeImg = v.getUint32(opt + 56, true), sizeHdr = v.getUint32(opt + 60, true);
    var img = new Uint8Array(sizeImg);
    img.set(b.subarray(0, sizeHdr));
    for (var k = 0; k < nsec; k++) {
      var s = opt + optsz + 40 * k;
      var vs = v.getUint32(s + 8, true), va = v.getUint32(s + 12, true), rs = v.getUint32(s + 16, true), ra = v.getUint32(s + 20, true);
      var n = vs ? Math.min(rs, vs) : rs;
      img.set(b.subarray(ra, ra + n), va);
    }
    var iv = new DataView(img.buffer);
    var rva = v.getUint32(opt + 112 + 8 * 5, true), rsz = v.getUint32(opt + 112 + 8 * 5 + 4, true);
    var delta = (BigInt(newBase) - base) & 0xffffffffffffffffn;
    for (var o = rva; o < rva + rsz;) {
      var page = iv.getUint32(o, true), bs = iv.getUint32(o + 4, true);
      if (!bs) break;
      for (var j = 0; j < (bs - 8) / 2; j++) {
        var e = iv.getUint16(o + 8 + 2 * j, true), t = e >> 12, at = page + (e & 0xfff);
        if (t === 10) iv.setBigUint64(at, (iv.getBigUint64(at, true) + delta) & 0xffffffffffffffffn, true);
        else if (t === 3) iv.setUint32(at, Number((BigInt(iv.getUint32(at, true)) + delta) & 0xffffffffn), true);
      }
      o += bs;
    }
    return img;
  }

  async function build(src, list, progress) {
    var root = rootOf(src);
    var have = new Set(src.paths());
    var out = new Uint8Array(list.size);
    var done = 0, total = list.files.length;
    var bad = [];
    var queue = list.files.slice();
    async function worker() {
      while (queue.length) {
        var f = queue.shift(), bytes;
        if (f.extra) {
          var r = await fetch(f.extra);
          if (!r.ok) throw new Error(f.extra + ': HTTP ' + r.status);
          bytes = new Uint8Array(await r.arrayBuffer());
        } else if (f.pe) {
          var path = root + f.pe;
          if (!have.has(path)) { bad.push(f.pe + ' (missing)'); continue; }
          var raw = await src.read(path);
          if (await sha256(raw) !== f.srcHash) { bad.push(f.pe); continue; }
          bytes = mapPE(raw, f.base);
        } else {
          var p = root + f.n.slice(1);           // "/Resources/x" -> "<root>Resources/x"
          if (!have.has(p)) { bad.push(f.n.slice(1) + ' (missing)'); continue; }
          bytes = await src.read(p);
        }
        if (bytes.length !== f.s || await sha256(bytes) !== f.h) { bad.push(f.n.slice(1)); continue; }
        out.set(bytes, f.o);
        done++;
        if (done % 50 === 0 || done === total) progress(done, total);
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (bad.length) {
      throw new Error(bad.length + ' file(s) do not match Geometry Dash ' + list.gameVersion + ' (Steam build ' + list.steamBuild +
        '), for example ' + bad.slice(0, 3).join(', ') + '. Update or verify the game in Steam, or the site needs a matching build.');
    }
    return out;
  }


  // ---- loading a zip from a link ----
  // share links point at a web page; turn the common ones into the file itself
  function directLink(u) {
    var m = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=)([\w-]{10,})/);
    if (m) return 'https://drive.usercontent.google.com/download?id=' + m[1] + '&export=download&confirm=t';
    if (/^https:\/\/(www\.)?dropbox\.com\//.test(u)) {
      // the file host itself allows other sites; dropbox.com's redirect to it may not
      var d = new URL(u); d.hostname = 'dl.dropboxusercontent.com'; d.searchParams.delete('dl'); return d.href;
    }
    return u;
  }
  // short links (tinyurl and the like) redirect without letting other sites read the redirect, so the relay looks up
  // where they point (it reads only the redirect, see shortLink in gd-relay-worker/worker.mjs)
  var SHORT = /^(www\.)?(tinyurl\.com|bit\.ly|is\.gd|v\.gd|t\.ly|cutt\.ly|shorturl\.at|rb\.gy)$/i;
  function relayBase() {
    if (window.__gdRelay) return String(window.__gdRelay).replace(/\/+$/, '');
    if (/\.vercel\.app$/.test(location.hostname)) return location.origin + '/api/relay';
    if (/\.pages\.dev$/.test(location.hostname)) return location.origin + '/relay';
    return 'https://gd-webport-b95.pages.dev/relay';
  }
  async function unshorten(u) {
    for (var hops = 0; hops < 5; hops++) {
      var h;
      try { h = new URL(u).hostname; } catch (e) { return u; }
      if (!SHORT.test(h)) return u;
      var r;
      try { r = await fetch(relayBase() + '/?resolve=' + encodeURIComponent(u)); }
      catch (e) { throw new Error('Could not open the short link. Use the full link instead.'); }
      if (!r.ok) throw new Error('Could not open the short link (HTTP ' + r.status + '). Use the full link instead.');
      u = (await r.json()).location;
    }
    throw new Error('The short link redirects too many times.');
  }
  function passHost(u) {
    try { var h = new URL(u).hostname; if (Array.isArray(window.__gdProxyPass) && window.__gdProxyPass.indexOf(h) < 0) window.__gdProxyPass.push(h); } catch (e) {}
  }
  // Big files from hosts that serve byte ranges (R2, S3, most CDNs) come down in parallel pieces: one long stream is
  // what rate-limited hosts (r2.dev) and long-distance links are slowest at, and a piece that fails is retried alone.
  var PIECE = 8 << 20, LANES = 6;
  async function rangesWork(u) {
    try {
      var r = await fetch(u, {headers: {Range: 'bytes=0-1'}});
      var b = r.status === 206 ? new Uint8Array(await r.arrayBuffer()) : null;
      if (r.status !== 206 && r.body) r.body.cancel();
      return !!b && b.length === 2;
    } catch (e) { return false; }
  }
  async function piecewise(u, total, progress) {
    var parts = new Array(Math.ceil(total / PIECE)), next = 0, got = 0, started = performance.now();
    function report() { progress(got, total, got / Math.max(0.001, (performance.now() - started) / 1000)); }
    async function lane() {
      while (next < parts.length) {
        var i = next++, from = i * PIECE, to = Math.min(total, from + PIECE) - 1;
        for (var attempt = 1; ; attempt++) {
          var mine = 0;
          try {
            var r = await fetch(u, {headers: {Range: 'bytes=' + from + '-' + to}});
            if (r.status !== 206) throw new Error('HTTP ' + r.status);
            var rd = r.body.getReader(), chunks = [];
            for (;;) {
              var x = await rd.read();
              if (x.done) break;
              chunks.push(x.value); mine += x.value.length; got += x.value.length; report();
            }
            if (mine !== to - from + 1) throw new Error('short piece');
            parts[i] = new Blob(chunks);
            break;
          } catch (e) {
            got -= mine;
            if (attempt >= 4) throw new Error('The download kept failing (' + e.message + '). Check your connection and try again.');
            await new Promise(function (res) { setTimeout(res, 800 * attempt); });
          }
        }
      }
    }
    var lanes = [];
    for (var k = 0; k < LANES; k++) lanes.push(lane());
    await Promise.all(lanes);
    var secs = (performance.now() - started) / 1000;
    console.info('[gd-local] downloaded ' + Math.round(total / 1048576) + ' MB in ' + secs.toFixed(1) + ' s (' + LANES + ' connections, ' +
      (total / 1048576 / secs).toFixed(1) + ' MB/s)');
    return new Blob(parts);
  }
  async function download(u, progress) {
    passHost(u);  // keep the page's own proxy layer out of this request
    var r, started = performance.now();
    try { r = await fetch(u); }
    catch (e) {
      if (!window.__gdRelay) {
        throw new Error('That host does not let other sites download from it. Use Dropbox, or set a relay (see RELAY.md) to load from Google Drive.');
      }
      r = await fetch(window.__gdRelay + '/?url=' + encodeURIComponent(u));
      // the relay only fetches Google Drive (and GD's servers): anything else is the host's own setting
      if (r.status === 403) {
        throw new Error(new URL(u).hostname + ' does not let other sites download from it. Allow this site in its ' +
          'CORS settings, or put the .zip on Dropbox.');
      }
    }
    if (!r.ok) throw new Error('The link answered HTTP ' + r.status + '. Check that it is shared publicly ("anyone with the link").');
    if (/text\/html/i.test(r.headers.get('content-type') || '')) {
      throw new Error('The link opened a web page instead of the file. Make sure it is shared publicly and points at the .zip itself.');
    }
    var total = parseInt(r.headers.get('content-length') || '0', 10), got = 0, parts = [];
    // a direct link (not through the relay) to a big file: switch to parallel pieces if the host serves ranges
    if (total > 4 * PIECE && r.url.indexOf(u) === 0 && /^bytes$/i.test(r.headers.get('accept-ranges') || 'bytes')) {
      r.body.cancel();
      if (await rangesWork(u)) return piecewise(u, total, progress);
      r = await fetch(u);
    }
    var rd = r.body.getReader();
    for (;;) {
      var x = await rd.read();
      if (x.done) break;
      parts.push(x.value); got += x.value.length;
      progress(got, total, got / Math.max(0.001, (performance.now() - started) / 1000));
    }
    return new Blob(parts);
  }
  async function fromLink(raw, progress) {
    var u = String(raw).trim();
    if (!/^https?:\/\//i.test(u)) throw new Error('That is not a link.');
    u = directLink(await unshorten(u));
    var blob = await download(u, progress);
    return fromZip(blob);
  }
  function linkParam() {
    try { return new URLSearchParams(location.search).get('files'); } catch (e) { return null; }
  }

  // ---- the prompt ----
  function overlay() {
    // the page stores all text scrambled and draws it with its ScSans font, so this box uses ScSans too
    var host = document.createElement('div');
    host.id = 'gdLocalPick';
    host.style.cssText = 'position:fixed;inset:0;z-index:99999';
    var el = host.attachShadow({mode: 'open'});
    el.innerHTML = '<style>:host{all:initial}.wrap{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:rgba(0,20,58,.8);color:#e6f2ff;overflow:auto}*{font-family:ScSans,sans-serif!important;font-weight:400!important;box-sizing:border-box}.card{max-width:540px;width:100%;padding:26px 28px;background:rgba(0,30,82,.94);border:3px solid #fff;border-radius:16px;box-shadow:0 0 0 3px #001a47,0 16px 40px rgba(0,10,40,.5);line-height:1.5}h2{margin:0 0 10px;font-size:24px;line-height:1.2;color:#fff;letter-spacing:0}p{margin:0 0 14px;font-size:14.5px;color:#cfe3fa}b{color:#fff}.row{display:flex;gap:10px;flex-wrap:wrap}.btn{position:relative;display:inline-block;padding:10px 18px;border:3px solid #fff;border-radius:999px;cursor:pointer;font-size:15px;line-height:1.2;color:#fff;background:rgba(0,26,71,.7);box-shadow:0 3px 0 #001a47;transition:transform .12s ease,background-color .12s ease}.btn:hover{background:#002a6e}.btn:active{transform:translateY(2px);box-shadow:0 1px 0 #001a47}.btn.go{background:#5ee037;color:#001a47}.btn.go:hover{background:#9cf27a}.btn:focus-within,.btn:focus-visible,input:focus-visible{outline:3px solid #fff;outline-offset:3px}.vh{position:absolute;width:1px;height:1px;opacity:0;overflow:hidden;clip:rect(0 0 0 0)}.sub{margin:18px 0 8px}input[type=url]{flex:1;min-width:0;padding:10px 14px;border-radius:999px;border:2px solid #8fb6e8;background:#001a47;color:#fff;font-size:14px;font-family:system-ui,sans-serif!important}input[type=url]::placeholder{color:#7f9fcc}#gdPickMsg{margin:16px 0 0;font-size:13px;color:#bcd8f5}</style><div class="wrap">' +
      '<div class="card">' +
      '<h2>Use your own copy of Geometry Dash</h2>' +
      '<p>This site does not include the game\'s files. Pick your Steam ' +
      '<b>Geometry Dash</b> folder (in Steam: Geometry Dash &gt; Manage &gt; Browse local files), or a .zip of that folder. ' +
      'The files are read in this browser only and are never uploaded. They are kept in this browser, so you only do this once.</p>' +
      '<div class="row">' +
      '<label class="btn go">Choose folder' +
      '<input id="gdPickDir" class="vh" type="file" webkitdirectory directory multiple></label>' +
      '<label class="btn">Choose .zip' +
      '<input id="gdPickZip" class="vh" type="file" accept=".zip,application/zip"></label></div>' +
      '<p class="sub">Or paste a link to a .zip of that folder (Dropbox, Google Drive with a relay, ' +
      'or any host that allows downloads from other sites):</p>' +
      '<div class="row" style="flex-wrap:nowrap"><input id="gdLinkIn" type="url" placeholder="https://...">' +
      '<button id="gdLinkGo" class="btn">Load</button></div>' +
      '<p id="gdPickMsg">Needs Geometry Dash 2.209 (Steam build 26002420).</p></div></div>';
    document.body.appendChild(host);
    el.remove = function () { host.remove(); };
    return el;
  }

  // kept in the browser's private file system (OPFS); Cache Storage refuses entries this big
  async function cached(size) {
    try {
      var dir = await navigator.storage.getDirectory();
      var f = await (await dir.getFileHandle(KEY)).getFile();
      if (f.size !== size) return null;
      return new Uint8Array(await f.arrayBuffer());
    } catch (e) { return null; }
  }
  async function remember(bytes) {
    try {
      if (navigator.storage.persist) await navigator.storage.persist();
      var dir = await navigator.storage.getDirectory();
      var w = await (await dir.getFileHandle(KEY, {create: true})).createWritable();
      await w.write(bytes);
      await w.close();
    } catch (e) {
      console.warn('Could not keep the game files in this browser; they will be asked for again next time.', e);
      try { (await navigator.storage.getDirectory()).removeEntry(KEY); } catch (_) {}
    }
  }

  // ---- the program files the Geode build needs (geode/image-steam.json lists them) ----
  // Geode's runtime loads GeometryDash.exe and the DLLs next to it into its own memory image. They are kept raw, in
  // their own file, so that geode/ can rebuild that image without the folder being picked again.
  var STEAM_KEY = 'geode-steam-v1.bin', STEAM_INDEX = 'geode-steam-v1.json';
  async function steamStored() {
    try {
      var dir = await navigator.storage.getDirectory();
      var index = JSON.parse(await (await (await dir.getFileHandle(STEAM_INDEX)).getFile()).text());
      var data = await (await dir.getFileHandle(STEAM_KEY)).getFile();
      return index.total === data.size ? {index: index, file: data} : null;
    } catch (e) { return null; }
  }
  async function saveSteam(src) {
    var want = (await (await fetch(new URL('geode/image-steam.json', location.origin), {cache: 'no-cache'})).json()).modules;
    var root = rootOf(src), lower = new Map();
    src.paths().forEach(function (p) { if (p.startsWith(root) && p.indexOf('/', root.length) < 0) lower.set(p.slice(root.length).toLowerCase(), p); });
    var parts = [], files = {}, total = 0;
    for (var i = 0; i < want.length; i++) {
      var m = want[i], path = lower.get(m.file.toLowerCase());
      if (!path) throw new Error(m.file + ' was not found in the Geometry Dash folder.');
      var raw = await src.read(path);
      if (await sha256(raw) !== m.sha256) throw new Error(m.file + ' does not match the version Geode needs. Update or verify the game in Steam.');
      files[m.file] = {o: total, s: raw.length};
      parts.push(raw); total += raw.length;
    }
    var dir = await navigator.storage.getDirectory();
    var w = await (await dir.getFileHandle(STEAM_KEY, {create: true})).createWritable();
    await w.write(new Blob(parts)); await w.close();
    w = await (await dir.getFileHandle(STEAM_INDEX, {create: true})).createWritable();
    await w.write(JSON.stringify({total: total, files: files})); await w.close();
  }

  // The game's loading screen shows a credit line whose text the patched gd.wasm reads from guest address 0xCFC1C0:
  // unused padding at the end of GeometryDash.exe's .rdata section (image offset 0x8FC1C0), which the game never reads.
  var CREDIT = 'By Megapixel';
  function writeCredit(buf, list) {
    var exe = list.files.find(function (f) { return f.pe === 'GeometryDash.exe'; });
    var at = exe.o + 0x8FC1C0;
    for (var i = 0; i < 32; i++) if (buf[at + i] !== 0 && buf[at + i] !== (CREDIT.charCodeAt(i) || 0)) return;  // not padding: leave it
    for (var k = 0; k < 32; k++) buf[at + k] = k < CREDIT.length ? CREDIT.charCodeAt(k) : 0;
  }

  // opts.steam: the Geode page also needs the raw program files (saveSteam); ask for the folder again if only they are missing
  async function loadLocalData(expectedSize, report, opts) {
    opts = opts || {};
    var list = await (await fetch(new URL('local_files.json', location.origin), {cache: 'no-cache'})).json();
    if (expectedSize === undefined) expectedSize = list.size;
    if (list.size !== expectedSize) throw new Error('local_files.json does not belong to this build.');
    var have = await cached(expectedSize);
    if (have && have.length === expectedSize && (!opts.steam || await steamStored())) {
      writeCredit(have, list); report(expectedSize, expectedSize); window.dispatchEvent(new Event('gd-local-data')); return have.buffer;
    }
    var el = overlay(), msg = el.querySelector('#gdPickMsg'), tried = false;
    if (have && have.length === expectedSize) msg.textContent = 'Geode needs a few more files from your Geometry Dash folder. Pick it once more; this is only needed once.';
    for (;;) {
      var src = await new Promise(function (resolve) {
        el.querySelector('#gdPickDir').onchange = function (e) { if (e.target.files.length) resolve([fromFolder(e.target.files)]); e.target.value = ''; };
        el.querySelector('#gdPickZip').onchange = function (e) { var f = e.target.files[0]; e.target.value = ''; if (f) resolve([fromZip(f)]); };
        function go(link) {
          msg.style.color = '#bcd8f5';
          // wrapped in an array so a failed download is caught below instead of rejecting this promise
          resolve([fromLink(link, function (got, total, speed) {
            var left = total && speed > 0 ? Math.max(0, Math.round((total - got) / speed)) : -1;
            msg.textContent = 'Downloading: ' + Math.round(got / 1048576) + (total ? ' / ' + Math.round(total / 1048576) : '') + ' MB' +
              (speed ? ', ' + (speed / 1048576).toFixed(1) + ' MB/s' : '') +
              (left >= 0 && got > 4 << 20 ? ', about ' + (left >= 90 ? Math.round(left / 60) + ' min' : left + ' s') + ' left' : '');
          })]);
        }
        el.querySelector('#gdLinkGo').onclick = function () { var v = el.querySelector('#gdLinkIn').value; if (v) go(v); };
        el.querySelector('#gdLinkIn').onkeydown = function (e) { if (e.key === 'Enter' && e.target.value) go(e.target.value); };
        // ?files=<link>: start straight away (a short link to the site with this in it works from anywhere)
        var auto = linkParam();
        if (auto && !tried) { tried = true; el.querySelector('#gdLinkIn').value = auto; go(auto); }
      });
      try {
        src = await src[0];
        msg.style.color = '#bcd8f5';
        if (have && have.length === expectedSize) {
          msg.textContent = 'Saving the files Geode needs...';
          await saveSteam(src);
          writeCredit(have, list);
          el.remove();
          window.dispatchEvent(new Event('gd-local-data'));
          return have.buffer;
        }
        var out = await build(src, list, function (d, t) {
          msg.textContent = 'Checking your files: ' + d + ' / ' + t;
          report(Math.round(expectedSize * d / t), expectedSize);
        });
        msg.textContent = 'Saving to this browser...';
        await remember(out);
        try { await saveSteam(src); }
        catch (e) { console.warn('Geode will ask for the folder again:', e); if (opts.steam) throw e; }
        window.dispatchEvent(new Event('gd-local-data'));   // the loading screen draws its logo from these files
        writeCredit(out, list);
        el.remove();
        return out.buffer;
      } catch (e) {
        console.error(e);
        msg.style.color = '#ffb4a8';
        msg.textContent = e.message;
      }
    }
  }

  window.GDLocal = {
    loadData: loadLocalData,
    steamFiles: steamStored,
    mapPE: mapPE,
    forget: async function () { try { await (await navigator.storage.getDirectory()).removeEntry(KEY); } catch (e) {} }
  };
})();
