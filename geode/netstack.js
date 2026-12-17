/* Geode mode's network, inside the page.
 *
 * Geode's runtime makes its own sockets: it sends DNS queries and opens TLS connections itself, and hands every socket's
 * bytes to fetch('<server>/vnet') (headers X-Vnet-Host "<address>#raw.<tcp|udp>.<port>.<id>" and X-Vnet-Port). Ale7208's
 * relay.py passes those bytes to the real servers, which needs a server that keeps connections open. Vercel and Pages
 * can't, so this file answers the sockets in the page instead:
 *   - port 53: a DNS server that gives each allowed hostname a made-up address (198.18.x.y) and refuses the rest
 *   - port 443: a TLS 1.3 server. Its certificates come from a certificate authority this page makes when it loads;
 *     the private keys can't be exported and are gone when the page closes. The game trusts that authority because
 *     its CA list (Resources/port-cacert.pem) is answered with it (geode_local.js).
 *   - the HTTP/1.1 requests inside are sent through the site's relay (gd-relay-worker/worker.mjs), which only forwards
 *     to Geometry Dash's and Geode's servers.
 * Everything uses the browser's own crypto (crypto.subtle). */
(function () {
  'use strict';
  var subtle = crypto.subtle, te = new TextEncoder(), td = new TextDecoder();
  var EMPTY = new Uint8Array(0), ZEROS = new Uint8Array(32);

  // ---------- bytes ----------
  function cat() {
    var n = 0, i, p = 0;
    for (i = 0; i < arguments.length; i++) n += arguments[i].length;
    var o = new Uint8Array(n);
    for (i = 0; i < arguments.length; i++) { o.set(arguments[i], p); p += arguments[i].length; }
    return o;
  }
  function u8(n) { return new Uint8Array([n & 255]); }
  function u16(n) { return new Uint8Array([n >> 8 & 255, n & 255]); }
  function u24(n) { return new Uint8Array([n >> 16 & 255, n >> 8 & 255, n & 255]); }
  function vec8(b) { return cat(u8(b.length), b); }
  function vec16(b) { return cat(u16(b.length), b); }
  function vec24(b) { return cat(u24(b.length), b); }
  function same(a, b) { if (a.length !== b.length) return false; var d = 0; for (var i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }
  function Reader(b) { this.b = b; this.p = 0; }
  Reader.prototype = {
    left: function () { return this.b.length - this.p; },
    need: function (n) { if (this.p + n > this.b.length) throw new Error('truncated'); },
    u8: function () { this.need(1); return this.b[this.p++]; },
    u16: function () { this.need(2); var v = this.b[this.p] << 8 | this.b[this.p + 1]; this.p += 2; return v; },
    u24: function () { this.need(3); var v = this.b[this.p] << 16 | this.b[this.p + 1] << 8 | this.b[this.p + 2]; this.p += 3; return v; },
    bytes: function (n) { this.need(n); var v = this.b.subarray(this.p, this.p + n); this.p += n; return v; },
    vec8: function () { return this.bytes(this.u8()); },
    vec16: function () { return this.bytes(this.u16()); }
  };

  // ---------- DER, for the certificates ----------
  function derLen(n) { if (n < 128) return u8(n); var b = []; while (n) { b.unshift(n & 255); n = Math.floor(n / 256); } return new Uint8Array([0x80 | b.length].concat(b)); }
  function tlv(tag) { var body = cat.apply(null, [].slice.call(arguments, 1)); return cat(u8(tag), derLen(body.length), body); }
  function SEQ() { return tlv.apply(null, [0x30].concat([].slice.call(arguments))); }
  function SET() { return tlv.apply(null, [0x31].concat([].slice.call(arguments))); }
  function oid(s) {
    var a = s.split('.').map(Number), out = [a[0] * 40 + a[1]];
    a.slice(2).forEach(function (v) { var t = []; do { t.unshift(v & 127); v = Math.floor(v / 128); } while (v); for (var i = 0; i < t.length - 1; i++) t[i] |= 128; out = out.concat(t); });
    return tlv(6, new Uint8Array(out));
  }
  function int(b) { var i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.subarray(i); if (b[0] & 128) b = cat(u8(0), b); return tlv(2, b); }
  function utcTime(d) {
    function p(x) { return String(x).padStart(2, '0'); }
    return tlv(0x17, te.encode(p(d.getUTCFullYear() % 100) + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + 'Z'));
  }
  function ecdsaDer(raw) { raw = new Uint8Array(raw); return SEQ(int(raw.slice(0, 32)), int(raw.slice(32))); }
  function name(cn) { return SEQ(SET(SEQ(oid('2.5.4.3'), tlv(0x0c, te.encode(cn))))); }
  function ext(id, critical, value) { return critical ? SEQ(oid(id), tlv(1, u8(255)), tlv(4, value)) : SEQ(oid(id), tlv(4, value)); }
  var ECDSA_SHA256 = SEQ(oid('1.2.840.10045.4.3.2'));

  async function sha256(d) { return new Uint8Array(await subtle.digest('SHA-256', d)); }
  async function certificate(o) {
    var spki = SEQ(SEQ(oid('1.2.840.10045.2.1'), oid('1.2.840.10045.3.1.7')), tlv(3, u8(0), o.pub));
    var serial = crypto.getRandomValues(new Uint8Array(16)); serial[0] = (serial[0] & 0x7f) | 0x10;
    var now = Date.now();
    var tbs = SEQ(tlv(0xa0, tlv(2, u8(2))), int(serial), ECDSA_SHA256, name(o.issuer),
      SEQ(utcTime(new Date(now - 86400e3)), utcTime(new Date(now + 30 * 86400e3))), name(o.subject), spki,
      tlv(0xa3, SEQ.apply(null, o.exts)));
    var sig = await subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, o.key, tbs);
    return SEQ(tbs, ECDSA_SHA256, tlv(3, u8(0), ecdsaDer(sig)));
  }
  function pem(der) {
    var s = '', b = '';
    for (var i = 0; i < der.length; i += 32768) b += String.fromCharCode.apply(null, der.subarray(i, i + 32768));
    b = btoa(b);
    for (var j = 0; j < b.length; j += 64) s += b.slice(j, j + 64) + '\n';
    return '-----BEGIN CERTIFICATE-----\n' + s + '-----END CERTIFICATE-----\n';
  }

  var CA_NAME = 'gd-web Geode mode (made in this browser)';
  var pki = null;
  function setup() {
    return pki || (pki = (async function () {
      var ec = {name: 'ECDSA', namedCurve: 'P-256'};
      var ca = await subtle.generateKey(ec, false, ['sign']), leaf = await subtle.generateKey(ec, false, ['sign']);
      var caPub = new Uint8Array(await subtle.exportKey('raw', ca.publicKey));
      var leafPub = new Uint8Array(await subtle.exportKey('raw', leaf.publicKey));
      var skid = (await sha256(caPub)).slice(0, 20);
      var caDer = await certificate({pub: caPub, key: ca.privateKey, issuer: CA_NAME, subject: CA_NAME, exts: [
        ext('2.5.29.19', true, SEQ(tlv(1, u8(255)))),
        ext('2.5.29.15', true, tlv(3, u8(1), u8(0x06))),            // keyCertSign, cRLSign
        ext('2.5.29.14', false, tlv(4, skid))]});
      var x25519 = false;
      try { await subtle.generateKey({name: 'X25519'}, false, ['deriveBits']); x25519 = true; } catch (e) {}
      return {ca: ca, caDer: caDer, caPem: pem(caDer), skid: skid, leaf: leaf, leafPub: leafPub, certs: new Map(), x25519: x25519};
    })());
  }
  async function hostCert(host) {
    var p = await setup();
    if (!p.certs.has(host)) {
      p.certs.set(host, certificate({pub: p.leafPub, key: p.ca.privateKey, issuer: CA_NAME, subject: host, exts: [
        ext('2.5.29.19', true, SEQ()),
        ext('2.5.29.15', true, tlv(3, u8(7), u8(0x80))),             // digitalSignature
        ext('2.5.29.37', false, SEQ(oid('1.3.6.1.5.5.7.3.1'))),      // serverAuth
        ext('2.5.29.17', false, SEQ(tlv(0x82, te.encode(host)))),
        ext('2.5.29.35', false, SEQ(tlv(0x80, p.skid)))]}));
    }
    return p.certs.get(host);
  }

  // ---------- which hosts, and where their requests go ----------
  var VERBOSE = typeof location !== 'undefined' && /[?&]vnetlog(?:[=&]|$)/.test(location.search);
  var GD = /(^|\.)(boomlings\.com|robtopgames\.(org|com|net)|ngfiles\.com|newgrounds\.com)$|^geometrydash(files|content)\.b-cdn\.net$/;
  var GEODE = /(^|\.)geode-sdk\.org$|^(github\.com|api\.github\.com|raw\.githubusercontent\.com|prevter\.github\.io|levelthumbs\.prevter\.me|git\.eclipse\.menu|api\.songfilehub\.com|bucket\.gdmobilewrlist\.com)$/;
  // answered in the page, never forwarded: DNS-over-HTTPS (with the same made-up addresses) and connectivity checks
  var LOCAL = /^((www\.)?cloudflare\.com|cloudflare-dns\.com|1dot1dot1dot1\.cloudflare-dns\.com|one\.one\.one\.one|dns\.google|(www\.)?google\.com)$/;
  function allowedHost(h) { h = h.toLowerCase().replace(/\.$/, ''); return GD.test(h) || GEODE.test(h) || LOCAL.test(h); }
  function relayFor(host) {
    var q = new URLSearchParams(location.search).get('relay');
    if (q) return q.replace(/\/$/, '') + '/';
    var vercel = 'https://gd-web-chi.vercel.app/api/relay';
    if (/\.vercel\.app$/.test(location.hostname)) return location.origin + '/api/relay';
    if (GD.test(host) || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return vercel;
    return location.origin + '/relay';
  }

  // ---------- DNS ----------
  var byAddress = new Map(), byName = new Map();
  function addressFor(host) {
    if (!byName.has(host)) {
      var n = byName.size + 1, ip = '198.18.' + (n >> 8 & 255) + '.' + (n & 255);
      byName.set(host, ip); byAddress.set(ip, host);
    }
    return byName.get(host);
  }
  function dnsAnswer(packet) {
    var r = new Reader(packet); r.p = 12; var parts = [];
    for (;;) { var len = r.u8(); if (!len) break; parts.push(td.decode(r.bytes(len))); }
    var kind = r.u16(), cls = r.u16(), host = parts.join('.').toLowerCase();
    var question = packet.subarray(12, r.p), answers = [], code = 0;
    if (VERBOSE) log('dns ' + host + ' type ' + kind);
    if (!allowedHost(host)) code = 3;
    else if (kind === 1 && cls === 1) {
      var ip = addressFor(host).split('.').map(Number);
      answers.push(cat(new Uint8Array([0xc0, 0x0c]), u16(1), u16(1), new Uint8Array([0, 0, 0, 60]), u16(4), new Uint8Array(ip)));
    }
    return cat.apply(null, [packet.subarray(0, 2), u16(0x8180 | code), u16(1), u16(answers.length), u16(0), u16(0), question].concat(answers));
  }
  function DnsSession() { this.buf = EMPTY; this.out = []; }
  DnsSession.prototype.feed = async function (data) {
    this.buf = cat(this.buf, data);
    while (this.buf.length >= 2) {
      var size = this.buf[0] << 8 | this.buf[1];
      if (this.buf.length < size + 2) break;
      var q = this.buf.slice(2, size + 2); this.buf = this.buf.slice(size + 2);
      try { var a = dnsAnswer(q); this.out.push(cat(u16(a.length), a)); } catch (e) { log('bad DNS query: ' + e.message); }
    }
  };

  // ---------- TLS 1.3 ----------
  async function hmac(key, data) {
    var k = await subtle.importKey('raw', key, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    return new Uint8Array(await subtle.sign('HMAC', k, data));
  }
  async function expand(prk, info, len) {
    var t = EMPTY, out = EMPTY;
    for (var i = 1; out.length < len; i++) { t = await hmac(prk, cat(t, info, u8(i))); out = cat(out, t); }
    return out.slice(0, len);
  }
  function expandLabel(secret, label, context, len) { return expand(secret, cat(u16(len), vec8(te.encode('tls13 ' + label)), vec8(context)), len); }
  async function deriveSecret(secret, label, transcript) { return expandLabel(secret, label, await sha256(transcript), 32); }

  function Cipher() {}
  Cipher.make = async function (secret) {
    var c = new Cipher();
    c.secret = secret;
    c.key = await subtle.importKey('raw', await expandLabel(secret, 'key', EMPTY, 16), 'AES-GCM', false, ['encrypt', 'decrypt']);
    c.iv = await expandLabel(secret, 'iv', EMPTY, 12);
    c.seq = 0;
    return c;
  };
  Cipher.prototype.nonce = function () {
    var n = this.iv.slice(), s = this.seq++;
    for (var i = 11; i >= 4 && s > 0; i--) { n[i] ^= s % 256; s = Math.floor(s / 256); }
    return n;
  };
  Cipher.prototype.seal = async function (type, data) {
    var inner = cat(data, u8(type)), len = inner.length + 16;
    var hdr = new Uint8Array([23, 3, 3, len >> 8, len & 255]);
    var ct = await subtle.encrypt({name: 'AES-GCM', iv: this.nonce(), additionalData: hdr}, this.key, inner);
    return cat(hdr, new Uint8Array(ct));
  };
  Cipher.prototype.open = async function (hdr, body) {
    var pt = new Uint8Array(await subtle.decrypt({name: 'AES-GCM', iv: this.nonce(), additionalData: hdr}, this.key, body));
    var i = pt.length - 1; while (i >= 0 && pt[i] === 0) i--;
    if (i < 0) throw new Error('empty record');
    return {type: pt[i], data: pt.subarray(0, i)};
  };

  var HRR_RANDOM = new Uint8Array([0xCF, 0x21, 0xAD, 0x74, 0xE5, 0x9A, 0x61, 0x11, 0xBE, 0x1D, 0x8C, 0x02, 0x1E, 0x65, 0xB8, 0x91,
    0xC2, 0xA2, 0x11, 0x16, 0x7A, 0xBB, 0x8C, 0x5E, 0x07, 0x9E, 0x09, 0xE2, 0xC8, 0xA8, 0x33, 0x9C]);
  var X25519 = 0x1d, P256 = 0x17;
  function hsMsg(type, body) { return cat(u8(type), u24(body.length), body); }
  function plainRecord(type, body) { return cat(u8(type), u16(0x0303), u16(body.length), body); }
  function extn(type, data) { return cat(u16(type), vec16(data)); }

  function parseHello(msg) {
    var r = new Reader(msg.subarray(4)), h = {groups: [], shares: new Map(), versions: [], alpn: [], ciphers: []};
    r.u16(); r.bytes(32); h.sid = r.vec8().slice();
    var cs = new Reader(r.vec16()); while (cs.left()) h.ciphers.push(cs.u16());
    r.vec8();
    var exts = new Reader(r.left() ? r.vec16() : EMPTY);
    while (exts.left()) {
      var type = exts.u16(), d = new Reader(exts.vec16());
      if (type === 0) { var list = new Reader(d.vec16()); while (list.left()) { var t = list.u8(), n = list.vec16(); if (t === 0) h.sni = td.decode(n).toLowerCase(); } }
      else if (type === 10) { var g = new Reader(d.vec16()); while (g.left()) h.groups.push(g.u16()); }
      else if (type === 43) { var v = new Reader(d.vec8()); while (v.left()) h.versions.push(v.u16()); }
      else if (type === 51) { var ks = new Reader(d.vec16()); while (ks.left()) { var grp = ks.u16(); h.shares.set(grp, ks.vec16().slice()); } }
      else if (type === 16) { var a = new Reader(d.vec16()); while (a.left()) h.alpn.push(td.decode(a.vec8())); }
    }
    return h;
  }

  var recent = [];   // the last messages, for the page's logs and for debugging
  function log(msg) { recent.push(msg); if (recent.length > 200) recent.shift(); console.log('[geode-net] ' + msg); }

  // host: the name the socket was opened for (from our DNS); plain: port 80, no TLS
  function Session(host, plain) {
    this.host = host; this.plain = plain;
    this.inbuf = EMPTY; this.hsbuf = EMPTY; this.http = EMPTY;
    this.out = []; this.closed = false; this.state = plain ? 'open' : 'hello';
    this.transcript = []; this.queue = Promise.resolve(); this.busy = false; this.continued = false; this.touched = Date.now();
  }
  Session.prototype.send = function (bytes) { this.out.push(bytes); };
  Session.prototype.run = function (fn) { var s = this; return (this.queue = this.queue.then(fn).catch(function (e) { s.fail(e); })); };
  Session.prototype.fail = function (e) {
    if (this.closed) return;
    log((this.host || '?') + ': ' + (e && e.message || e));
    if (!this.wcipher && !this.plain) this.send(plainRecord(21, new Uint8Array([2, 40])));
    this.closed = true;
  };
  Session.prototype.feed = function (data) {
    var s = this;
    if (this.plain) { this.http = cat(this.http, data); this.pump(); return this.queue; }
    return this.run(async function () {
      s.inbuf = cat(s.inbuf, data);
      while (!s.closed && s.inbuf.length >= 5) {
        var len = s.inbuf[3] << 8 | s.inbuf[4];
        if (s.inbuf.length < 5 + len) break;
        var hdr = s.inbuf.slice(0, 5), body = s.inbuf.slice(5, 5 + len);
        s.inbuf = s.inbuf.slice(5 + len);
        await s.record(hdr[0], hdr, body);
      }
    });
  };
  Session.prototype.record = async function (type, hdr, body) {
    if (type === 20) return;                                   // change_cipher_spec (compatibility, ignored)
    if (type === 21 && !this.rcipher) { log(this.host + ': client alert ' + body[1]); this.closed = true; return; }
    if (type === 22 && !this.rcipher) { this.hsbuf = cat(this.hsbuf, body); return this.handshakes(); }
    if (type === 23 && this.rcipher) {
      var m = await this.rcipher.open(hdr, body);
      if (m.type === 22) { this.hsbuf = cat(this.hsbuf, m.data); return this.handshakes(); }
      if (m.type === 23) { if (this.state !== 'open') throw new Error('data before Finished'); this.http = cat(this.http, m.data); this.pump(); return; }
      if (m.type === 21) { if (m.data[1] === 0) await this.close(); else { log(this.host + ': client alert ' + m.data[1] + ' in state ' + this.state); this.closed = true; } return; }
    }
    throw new Error('unexpected record type ' + type);
  };
  Session.prototype.handshakes = async function () {
    while (this.hsbuf.length >= 4) {
      var len = this.hsbuf[1] << 16 | this.hsbuf[2] << 8 | this.hsbuf[3];
      if (this.hsbuf.length < 4 + len) break;
      var msg = this.hsbuf.slice(0, 4 + len); this.hsbuf = this.hsbuf.slice(4 + len);
      await this.handshake(msg[0], msg);
    }
  };
  Session.prototype.handshake = async function (type, msg) {
    if (type === 1 && (this.state === 'hello' || this.state === 'retry')) return this.clientHello(msg);
    if (type === 20 && this.state === 'finished') {
      if (!same(msg.subarray(4), this.clientFinished)) throw new Error('client Finished does not match');
      this.rcipher = await Cipher.make(this.clientApp);
      this.state = 'open';
      // a session ticket, as real servers send; it is never accepted (no resumption), so its contents don't matter
      this.send(await this.wcipher.seal(22, hsMsg(4, cat(new Uint8Array([0, 0, 0x1c, 0x20]), crypto.getRandomValues(new Uint8Array(4)),
        vec8(u8(0)), vec16(crypto.getRandomValues(new Uint8Array(32))), u16(0)))));
      return;
    }
    if (type === 24 && this.state === 'open') {                 // KeyUpdate
      this.rcipher = await Cipher.make(await expandLabel(this.rcipher.secret, 'traffic upd', EMPTY, 32));
      if (msg[4] === 1) {
        this.send(await this.wcipher.seal(22, hsMsg(24, u8(0))));
        this.wcipher = await Cipher.make(await expandLabel(this.wcipher.secret, 'traffic upd', EMPTY, 32));
      }
      return;
    }
    throw new Error('unexpected handshake message ' + type + ' in state ' + this.state);
  };
  Session.prototype.clientHello = async function (msg) {
    var h = parseHello(msg), p = await setup();
    if (h.versions.indexOf(0x0304) < 0) throw new Error('the client does not offer TLS 1.3');
    if (h.ciphers.indexOf(0x1301) < 0) throw new Error('the client does not offer TLS_AES_128_GCM_SHA256');
    var host = h.sni || this.host;
    if (!host || !allowedHost(host)) throw new Error('TLS for ' + (host || 'an unnamed host') + ' refused');
    if (this.host && h.sni && h.sni !== this.host) throw new Error('TLS name ' + h.sni + ' differs from ' + this.host);
    this.host = host;

    var group = p.x25519 && h.shares.has(X25519) ? X25519 : h.shares.has(P256) ? P256 : 0;
    if (!group) {
      var want = p.x25519 && h.groups.indexOf(X25519) >= 0 ? X25519 : h.groups.indexOf(P256) >= 0 ? P256 : 0;
      if (!want || this.state === 'retry') throw new Error('no usable key exchange group');
      var hrr = hsMsg(2, cat(u16(0x0303), HRR_RANDOM, vec8(h.sid), u16(0x1301), u8(0),
        vec16(cat(extn(43, u16(0x0304)), extn(51, u16(want))))));
      this.transcript = [hsMsg(254, await sha256(msg)), hrr];
      this.send(plainRecord(22, hrr));
      if (h.sid.length) { this.send(plainRecord(20, u8(1))); this.ccsSent = true; }
      this.state = 'retry';
      return;
    }
    this.transcript.push(msg);

    var alg = group === X25519 ? {name: 'X25519'} : {name: 'ECDH', namedCurve: 'P-256'};
    var kp = await subtle.generateKey(alg, false, ['deriveBits']);
    var pub = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
    var peer = await subtle.importKey('raw', h.shares.get(group), alg, false, []);
    var shared = new Uint8Array(await subtle.deriveBits({name: alg.name, public: peer}, kp.privateKey, 256));

    var sh = hsMsg(2, cat(u16(0x0303), crypto.getRandomValues(new Uint8Array(32)), vec8(h.sid), u16(0x1301), u8(0),
      vec16(cat(extn(43, u16(0x0304)), extn(51, cat(u16(group), vec16(pub)))))));
    this.transcript.push(sh);
    this.send(plainRecord(22, sh));
    if (h.sid.length && !this.ccsSent) this.send(plainRecord(20, u8(1)));

    var early = await hmac(ZEROS, ZEROS);
    var hs = await hmac(await deriveSecret(early, 'derived', EMPTY), shared);
    var t = cat.apply(null, this.transcript);
    var cHs = await deriveSecret(hs, 'c hs traffic', t), sHs = await deriveSecret(hs, 's hs traffic', t);
    var w = await Cipher.make(sHs);

    var ee = hsMsg(8, vec16(h.alpn.indexOf('http/1.1') >= 0 ? extn(16, vec16(vec8(te.encode('http/1.1')))) : EMPTY));
    var cert = hsMsg(11, cat(u8(0), vec24(cat(vec24(await hostCert(host)), u16(0)))));
    this.transcript.push(ee, cert);
    var signed = cat(new Uint8Array(64).fill(32), te.encode('TLS 1.3, server CertificateVerify'), u8(0), await sha256(cat.apply(null, this.transcript)));
    var cv = hsMsg(15, cat(u16(0x0403), vec16(ecdsaDer(await subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, p.leaf.privateKey, signed)))));
    this.transcript.push(cv);
    var fin = hsMsg(20, await hmac(await expandLabel(sHs, 'finished', EMPTY, 32), await sha256(cat.apply(null, this.transcript))));
    this.transcript.push(fin);
    this.send(await w.seal(22, cat(ee, cert, cv, fin)));

    t = cat.apply(null, this.transcript);
    var master = await hmac(await deriveSecret(hs, 'derived', EMPTY), ZEROS);
    this.clientApp = await deriveSecret(master, 'c ap traffic', t);
    this.wcipher = await Cipher.make(await deriveSecret(master, 's ap traffic', t));
    this.clientFinished = await hmac(await expandLabel(cHs, 'finished', EMPTY, 32), await sha256(t));
    this.rcipher = await Cipher.make(cHs);
    this.state = 'finished';
    this.transcript = null;
  };
  Session.prototype.write = async function (bytes) {
    if (this.plain) { this.send(bytes); return; }
    for (var i = 0; i < bytes.length; i += 16384) this.send(await this.wcipher.seal(23, bytes.subarray(i, i + 16384)));
  };
  Session.prototype.close = async function () {
    if (this.closed) return;
    if (this.wcipher) this.send(await this.wcipher.seal(21, new Uint8Array([1, 0])));
    this.closed = true;
  };

  // ---------- HTTP/1.1 ----------
  function find(b, seq, from) {
    outer: for (var i = from || 0; i + seq.length <= b.length; i++) { for (var j = 0; j < seq.length; j++) if (b[i + j] !== seq[j]) continue outer; return i; }
    return -1;
  }
  var CRLF2 = te.encode('\r\n\r\n'), CRLF = te.encode('\r\n');
  // returns {req, used} or null while incomplete
  function parseRequest(b) {
    var end = find(b, CRLF2);
    if (end < 0) { if (b.length > 65536) throw new Error('request head too large'); return null; }
    var lines = td.decode(b.subarray(0, end)).split('\r\n'), first = lines.shift().split(' ');
    var headers = {};
    lines.forEach(function (l) { var i = l.indexOf(':'); if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); });
    var req = {method: first[0], target: first[1], headers: headers, head: end + 4}, pos = end + 4;
    if (/chunked/i.test(headers['transfer-encoding'] || '')) {
      var parts = [];
      for (;;) {
        var e = find(b, CRLF, pos); if (e < 0) return {req: req, partial: true};
        var size = parseInt(td.decode(b.subarray(pos, e)), 16); pos = e + 2;
        if (b.length < pos + size + 2) return {req: req, partial: true};
        if (!size) { var t = find(b, CRLF, pos); if (t < 0) return {req: req, partial: true}; pos = t + 2; break; }
        parts.push(b.subarray(pos, pos + size)); pos += size + 2;
      }
      req.body = cat.apply(null, parts);
    } else {
      var n = parseInt(headers['content-length'] || '0', 10);
      if (b.length < pos + n) return {req: req, partial: true};
      req.body = b.slice(pos, pos + n); pos += n;
    }
    return {req: req, used: pos};
  }
  var REASON = {200: 'OK', 201: 'Created', 204: 'No Content', 206: 'Partial Content', 301: 'Moved Permanently', 302: 'Found', 304: 'Not Modified',
    400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 429: 'Too Many Requests',
    500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable'};
  Session.prototype.pump = function () {
    var s = this;
    if (this.busy || this.closed || !this.http.length) return;
    var got = parseRequest(this.http);
    if (!got) return;
    if (got.partial) {
      if (/100-continue/i.test(got.req.headers.expect || '') && !this.continued) {
        this.continued = true;
        this.run(function () { return s.write(te.encode('HTTP/1.1 100 Continue\r\n\r\n')); });
      }
      return;
    }
    this.http = this.http.slice(got.used); this.continued = false; this.busy = true;
    var req = got.req, closeAfter = /close/i.test(req.headers.connection || '');
    forward(this.host, req).then(function (res) {
      return s.run(async function () {
        var noBody = req.method === 'HEAD' || res.status === 204 || res.status === 304;
        var head = 'HTTP/1.1 ' + res.status + ' ' + (REASON[res.status] || 'Status') + '\r\n' +
          'Content-Type: ' + res.type + '\r\nContent-Length: ' + res.body.length + '\r\n' +
          'Connection: ' + (closeAfter ? 'close' : 'keep-alive') + '\r\n\r\n';
        await s.write(noBody ? te.encode(head) : cat(te.encode(head), res.body));
        if (closeAfter) await s.close();
      });
    }).then(function () { s.busy = false; s.pump(); });
  };
  function b64url(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); var b = atob(s + '==='.slice((s.length + 3) % 4)), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function localAnswer(host, req) {
    var u = new URL(req.target, 'https://' + host), q = u.searchParams;
    if (/^\/(dns-query|resolve)$/.test(u.pathname)) {
      if (req.method === 'POST' || q.get('dns')) {
        var packet = req.method === 'POST' ? req.body : b64url(q.get('dns'));
        return {status: 200, type: 'application/dns-message', body: dnsAnswer(packet)};
      }
      var name = (q.get('name') || '').toLowerCase().replace(/\.$/, ''), type = q.get('type') || 'A', ok = allowedHost(name);
      if (VERBOSE) log('doh ' + name + ' ' + type);
      var answer = ok && (type === 'A' || type === '1') ? [{name: name + '.', type: 1, TTL: 60, data: addressFor(name)}] : [];
      return {status: 200, type: 'application/dns-json', body: te.encode(JSON.stringify({Status: ok ? 0 : 3, TC: false, RD: true, RA: true, AD: false, CD: false,
        Question: [{name: name + '.', type: type === 'A' ? 1 : +type || 0}], Answer: answer}))};
    }
    return {status: 200, type: 'text/plain', body: EMPTY};
  }
  async function forward(host, req) {
    var url = 'https://' + host + req.target, started = Date.now();
    function reply(status, text) { return {status: status, type: 'text/plain', body: te.encode(text)}; }
    if (LOCAL.test(host)) { try { return localAnswer(host, req); } catch (e) { return reply(400, e.message); } }
    if (!/^\//.test(req.target)) return reply(400, 'origin-form request target expected');
    if (['GET', 'HEAD', 'POST'].indexOf(req.method) < 0) return reply(405, req.method + ' is not supported in the browser');
    var relay = relayFor(host), init = {method: req.method === 'POST' ? 'POST' : 'GET', headers: {}};
    if (req.headers.accept) init.headers.Accept = req.headers.accept;
    if (req.method === 'POST') { init.body = req.body; init.headers['Content-Type'] = req.headers['content-type'] || 'application/x-www-form-urlencoded'; }
    try {
      var r = await GDNet.fetch(relay + '?url=' + encodeURIComponent(url), init);
      var body = new Uint8Array(await r.arrayBuffer());
      if (/[?&]vnetlog(?:[=&]|$)/.test(location.search)) log(req.method + ' ' + host + req.target.split('?')[0] + ' -> ' + r.status + ' ' + body.length + ' B ' + (Date.now() - started) + ' ms');
      return {status: r.status, type: r.headers.get('content-type') || 'application/octet-stream', body: body};
    } catch (e) {
      log(req.method + ' ' + host + ' failed: ' + e.message);
      return reply(502, 'the relay could not be reached');
    }
  }

  // ---------- the vnet endpoint ----------
  var sessions = new Map();
  function prune() {
    var now = Date.now();
    sessions.forEach(function (s, k) { if (now - s.touched > 120e3 || (s.closed && !s.out.length && now - s.touched > 30e3)) sessions.delete(k); });
  }
  // returns {status, body}
  async function exchange(destination, port, data) {
    var m = /^([^#]+)#raw\.(tcp|udp)\.(\d+)\.(\d+)$/.exec(destination);
    if (!m || +m[3] !== port) return {status: 400, body: EMPTY};
    var host = m[1].toLowerCase(), key = destination + ':' + port, s = sessions.get(key);
    if (!s) {
      prune();
      if (port === 53) s = new DnsSession();
      else if (port === 443 || port === 80) {
        var name = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? byAddress.get(host) : host;
        if (!name || !allowedHost(name)) { log('connection to ' + host + ':' + port + ' refused'); return {status: 403, body: EMPTY}; }
        s = new Session(name, port === 80);
        if (VERBOSE) log('connect ' + name + ':' + port);
      } else { log('port ' + port + ' is not supported (' + host + ')'); return {status: 403, body: EMPTY}; }
      s.born = performance.now(); s.trace = [];
      sessions.set(key, s);
    }
    s.touched = Date.now();
    var t0 = performance.now(); s.polls = (s.polls || 0) + 1; s.lastPoll = Math.round(t0 - (s.born || t0));
    if (data && data.length) await s.feed(new Uint8Array(data));
    else if (s.queue) await s.queue;
    var out = s.out.length ? cat.apply(null, s.out) : EMPTY;
    s.out = [];
    if (VERBOSE && (data && data.length || out.length) && s.trace) s.trace.push([Math.round(t0 - s.born), data ? data.length : 0, out.length, Math.round(performance.now() - t0), s.state]);
    if (s.closed && !out.length) { sessions.delete(key); return {status: 410, body: EMPTY}; }
    return {status: 200, body: out};
  }

  var GDNet = globalThis.GDNet = {
    exchange: exchange,
    caPem: async function () { return (await setup()).caPem; },
    setup: setup,
    allowedHost: allowedHost,
    logs: recent,
    fetch: function (u, i) { return fetch(u, i); },  // geode_local.js points this at the page's own fetch
    sessions: function () { var o = []; sessions.forEach(function (s, k) { o.push({key: k, host: s.host, state: s.state, closed: s.closed, inbuf: s.inbuf && s.inbuf.length, http: s.http && s.http.length, busy: s.busy, out: s.out.length, age: Date.now() - s.touched, trace: s.trace, polls: s.polls, lastPoll: s.lastPoll}); }); return o; },
    _test: {Session: Session, dnsAnswer: dnsAnswer, addressFor: addressFor, parseRequest: parseRequest}
  };
})();
