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
  function passHost(u) {
    try { var h = new URL(u).hostname; if (Array.isArray(window.__gdProxyPass) && window.__gdProxyPass.indexOf(h) < 0) window.__gdProxyPass.push(h); } catch (e) {}
  }
  async function download(u, progress) {
    passHost(u);  // keep the page's own proxy layer out of this request
    var r;
    try { r = await fetch(u); }
    catch (e) {
      if (!window.__gdRelay) {
        throw new Error('That host does not let other sites download from it. Use Dropbox, or set a relay (see RELAY.md) to load from Google Drive.');
      }
      r = await fetch(window.__gdRelay + '/?url=' + encodeURIComponent(u));
    }
    if (!r.ok) throw new Error('The link answered HTTP ' + r.status + '. Check that it is shared publicly ("anyone with the link").');
    if (/text\/html/i.test(r.headers.get('content-type') || '')) {
      throw new Error('The link opened a web page instead of the file. Make sure it is shared publicly and points at the .zip itself.');
    }
    var total = parseInt(r.headers.get('content-length') || '0', 10), got = 0, parts = [];
    var rd = r.body.getReader();
    for (;;) {
      var x = await rd.read();
      if (x.done) break;
      parts.push(x.value); got += x.value.length;
      progress(got, total);
    }
    return new Blob(parts);
  }
  async function fromLink(raw, progress) {
    var u = directLink(String(raw).trim());
    if (!/^https?:\/\//i.test(u)) throw new Error('That is not a link.');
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
    el.innerHTML = '<style>:host{all:initial}.wrap{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;' +
      'background:rgba(0,0,0,.85);color:#eee}</style><div class="wrap">' + '<style>*{font-family:ScSans,sans-serif!important;font-weight:400!important}b{color:#fff}input{font-family:system-ui,sans-serif!important}</style>' +
      '<div style="max-width:520px;padding:28px;background:#1d1f24;border-radius:12px;line-height:1.5">' +
      '<h2 style="margin:0 0 10px;font-size:20px">Use your own copy of Geometry Dash</h2>' +
      '<p style="margin:0 0 14px;font-size:14px;color:#bbb">This site does not include the game\'s files. Pick your Steam ' +
      '<b>Geometry Dash</b> folder (in Steam: Geometry Dash &gt; Manage &gt; Browse local files), or a .zip of that folder. ' +
      'The files are read in this browser only and are never uploaded. They are kept in this browser, so you only do this once.</p>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap">' +
      '<label style="padding:10px 16px;background:#3b82f6;border-radius:8px;cursor:pointer">Choose folder' +
      '<input id="gdPickDir" type="file" webkitdirectory directory multiple style="display:none"></label>' +
      '<label style="padding:10px 16px;background:#444;border-radius:8px;cursor:pointer">Choose .zip' +
      '<input id="gdPickZip" type="file" accept=".zip,application/zip" style="display:none"></label></div>' +
      '<p style="margin:16px 0 8px;font-size:14px;color:#bbb">Or paste a link to a .zip of that folder (Dropbox, Google Drive with a relay, ' +
      'or any host that allows downloads from other sites):</p>' +
      '<div style="display:flex;gap:8px"><input id="gdLinkIn" type="url" placeholder="https://..." style="flex:1;min-width:0;padding:9px 10px;' +
      'border-radius:8px;border:1px solid #444;background:#111;color:#eee;font-size:13px">' +
      '<button id="gdLinkGo" style="padding:9px 16px;border:0;border-radius:8px;background:#444;color:#eee;cursor:pointer;font-size:14px">Load</button></div>' +
      '<p id="gdPickMsg" style="margin:14px 0 0;font-size:13px;color:#9ca3af">Needs Geometry Dash 2.209 (Steam build 26002420).</p></div></div>';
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

  // The game's loading screen shows a credit line whose text the patched gd.wasm reads from guest address 0xCFC1C0:
  // unused padding at the end of GeometryDash.exe's .rdata section (image offset 0x8FC1C0), which the game never reads.
  var CREDIT = 'By Megapixel';
  function writeCredit(buf, list) {
    var exe = list.files.find(function (f) { return f.pe === 'GeometryDash.exe'; });
    var at = exe.o + 0x8FC1C0;
    for (var i = 0; i < 32; i++) if (buf[at + i] !== 0 && buf[at + i] !== (CREDIT.charCodeAt(i) || 0)) return;  // not padding: leave it
    for (var k = 0; k < 32; k++) buf[at + k] = k < CREDIT.length ? CREDIT.charCodeAt(k) : 0;
  }

  async function loadLocalData(expectedSize, report) {
    var list = await (await fetch('local_files.json', {cache: 'no-cache'})).json();
    if (list.size !== expectedSize) throw new Error('local_files.json does not belong to this build.');
    var have = await cached(expectedSize);
    if (have && have.length === expectedSize) { writeCredit(have, list); report(expectedSize, expectedSize); return have.buffer; }
    var el = overlay(), msg = el.querySelector('#gdPickMsg'), tried = false;
    for (;;) {
      var src = await new Promise(function (resolve) {
        el.querySelector('#gdPickDir').onchange = function (e) { if (e.target.files.length) resolve([fromFolder(e.target.files)]); e.target.value = ''; };
        el.querySelector('#gdPickZip').onchange = function (e) { var f = e.target.files[0]; e.target.value = ''; if (f) resolve([fromZip(f)]); };
        function go(link) {
          msg.style.color = '#9ca3af';
          // wrapped in an array so a failed download is caught below instead of rejecting this promise
          resolve([fromLink(link, function (got, total) {
            msg.textContent = 'Downloading: ' + Math.round(got / 1048576) + (total ? ' / ' + Math.round(total / 1048576) : '') + ' MB';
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
        msg.style.color = '#9ca3af';
        var out = await build(src, list, function (d, t) {
          msg.textContent = 'Checking your files: ' + d + ' / ' + t;
          report(Math.round(expectedSize * d / t), expectedSize);
        });
        msg.textContent = 'Saving to this browser...';
        await remember(out);
        writeCredit(out, list);
        el.remove();
        return out.buffer;
      } catch (e) {
        console.error(e);
        msg.style.color = '#f87171';
        msg.textContent = e.message;
      }
    }
  }

  window.GDLocal = {
    loadData: loadLocalData,
    forget: async function () { try { await (await navigator.storage.getDirectory()).removeEntry(KEY); } catch (e) {} }
  };
})();
