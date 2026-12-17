// Drives geode/netstack.js with Node's OpenSSL client: DNS, then TLS 1.3 with certificate checking, then HTTP.
globalThis.location = {search: '?vnetlog', hostname: 'localhost', origin: 'http://localhost:8766'};
// usage: node tools/geode_net_test.cjs geode/netstack.js
require(require('path').resolve(process.argv[2]));
const tls = require('tls'), {Duplex} = require('stream');
GDNet.fetch = async (u, init) => new Response('hello from ' + decodeURIComponent(u.split('url=')[1]) + ' body=' + (init.body ? Buffer.from(init.body).toString() : ''), {status: 200, headers: {'content-type': 'text/plain'}});
let id = 0;
async function dns(name) {
  const q = Buffer.concat([Buffer.from([0x12, 0x34, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...name.split('.').map(p => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])), Buffer.from([0, 0, 1, 0, 1])]);
  const r = await GDNet.exchange('8.8.8.8#raw.udp.53.' + (++id), 53, Buffer.concat([Buffer.from([q.length >> 8, q.length & 255]), q]));
  const b = Buffer.from(r.body); const an = b.readUInt16BE(2 + 6), code = b[2 + 3] & 15;
  return code ? 'NXDOMAIN' : an ? [...b.subarray(b.length - 4)].join('.') : 'none';
}
function connect(ip, servername, ca, opts = {}) {
  const dest = ip + '#raw.tcp.443.' + (++id);
  let pending = [];
  const sock = new Duplex({
    read() {},
    write(chunk, enc, cb) { pending.push(chunk); cb(); }
  });
  const timer = setInterval(async () => {
    const data = pending.length ? Buffer.concat(pending) : Buffer.alloc(0); pending = [];
    const r = await GDNet.exchange(dest, 443, data);
    if (r.body.length) sock.push(Buffer.from(r.body));
    if (r.status === 410) { clearInterval(timer); sock.push(null); }
  }, 20);
  return {socket: tls.connect({socket: sock, servername, ca, ALPNProtocols: ['h2', 'http/1.1'], ...opts}), stop: () => clearInterval(timer)};
}
(async () => {
  const ca = await GDNet.caPem();
  console.log('dns geode', await dns('api.geode-sdk.org'), 'boomlings', await dns('www.boomlings.com'), 'evil', await dns('evil.example.com'));
  for (const [groups, label] of [[undefined, 'default'], ['P-256', 'P-256 only'], ['secp384r1:P-256', 'HRR']]) {
    const ip = await dns('api.geode-sdk.org');
    const c = connect(ip, 'api.geode-sdk.org', ca, groups ? {ecdhCurve: groups} : {});
    await new Promise((res, rej) => {
      let got = '';
      c.socket.on('secureConnect', () => {
        console.log(label, 'handshake ok', c.socket.getProtocol(), c.socket.alpnProtocol, 'authorized', c.socket.authorized);
        c.socket.write('POST /v1/mods?x=1 HTTP/1.1\r\nHost: api.geode-sdk.org\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}');
        c.socket.write('GET /second HTTP/1.1\r\nHost: api.geode-sdk.org\r\nConnection: close\r\n\r\n');
      });
      c.socket.on('data', d => got += d);
      c.socket.on('end', () => { console.log(got.replace(/\r\n/g, ' | ')); c.stop(); res(); });
      c.socket.on('error', e => { console.log(label, 'ERROR', e.message); c.stop(); res(); });
    });
  }
  // a wrong CA must fail
  const bad = connect(await dns('api.geode-sdk.org'), 'api.geode-sdk.org', undefined);
  await new Promise(res => { bad.socket.on('error', e => { console.log('untrusted CA rejected:', e.code); bad.stop(); res(); }); bad.socket.on('secureConnect', () => { console.log('UNEXPECTED trust'); bad.stop(); res(); }); });
  process.exit(0);
})();
