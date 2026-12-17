// gd-relay as a Cloudflare Worker: the same rules as the Rust gd-relay (src/main.rs in gd-relay).
// GET/POST /?url=<encoded URL> forwards to Geometry Dash's servers (and Google Drive, for a zip of your own game
// files) and adds the headers browsers need. Any other host is refused, so it is not an open proxy.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Private-Network': 'true',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Type',
};

function allowed(u) {
  let h;
  try { h = new URL(u).hostname.toLowerCase(); } catch { return false; }
  const under = (d) => h === d || h.endsWith('.' + d);
  return under('boomlings.com') || under('robtopgames.org') || under('ngfiles.com') || under('newgrounds.com')
    || h === 'geometrydashfiles.b-cdn.net' || h === 'geometrydashcontent.b-cdn.net'
    || h === 'drive.google.com' || h === 'drive.usercontent.google.com' || h.endsWith('.googleusercontent.com');
}

// Geode mode (geode/netstack.js) also reaches Geode's own servers: its mod index, the loader's update check and the
// data a few bundled mods load. GitHub only for the geode-sdk organisation.
const GEODE_HOSTS = new Set(['api.geode-sdk.org', 'geode-sdk.org', 'www.geode-sdk.org', 'prevter.github.io',
  'levelthumbs.prevter.me', 'git.eclipse.menu', 'api.songfilehub.com', 'bucket.gdmobilewrlist.com']);
export function geodeAllowed(u) {
  let t;
  try { t = new URL(u); } catch { return false; }
  if (t.protocol !== 'https:') return false;
  const h = t.hostname.toLowerCase(), p = t.pathname;
  if (GEODE_HOSTS.has(h) || h.endsWith('.geode-sdk.org')) return true;
  if (h === 'github.com' && p === '/robots.txt') return true;   // Geode's connectivity check
  if (h === 'github.com' || h === 'raw.githubusercontent.com') return /^\/geode-sdk\//i.test(p);
  if (h === 'api.github.com') return /^\/repos\/geode-sdk\//i.test(p);
  return false;
}

// /?resolve=<short link>: answers {"location": ...}, where a link shortener points. Only the redirect is read, never a
// file, and only for these shorteners, so players can load their game files from a short link (gd_local.js).
const SHORT_HOSTS = new Set(['tinyurl.com', 'bit.ly', 'is.gd', 'v.gd', 't.ly', 'cutt.ly', 'shorturl.at', 'rb.gy']);
export function shortLink(u) {
  let t;
  try { t = new URL(u); } catch { return false; }
  return (t.protocol === 'https:' || t.protocol === 'http:') && SHORT_HOSTS.has(t.hostname.toLowerCase().replace(/^www\./, ''));
}
async function resolveShort(link, upstreamFetch) {
  if (!shortLink(link)) return text(403, 'gd-relay only looks up short links\n');
  let r;
  try { r = await upstreamFetch(link, {method: 'GET', redirect: 'manual', headers: {'User-Agent': ''}}); }
  catch (e) { return text(502, 'upstream error: ' + e.message + '\n'); }
  const loc = r.headers.get('Location');
  try { await r.body?.cancel(); } catch {}
  if (r.status < 300 || r.status >= 400 || !loc) return text(404, 'that short link does not point anywhere\n');
  return new Response(JSON.stringify({location: new URL(loc, link).href}),
    {status: 200, headers: {...CORS, 'Content-Type': 'application/json'}});
}

// newgrounds.com/audio/download/<id> refuses non-browser clients; returns the song id for that route
function songId(u) {
  let t;
  try { t = new URL(u); } catch { return null; }
  const h = t.hostname.toLowerCase();
  if (h !== 'newgrounds.com' && h !== 'www.newgrounds.com') return null;
  const m = t.pathname.match(/^\/audio\/download\/(\d+)\/?$/);
  return m ? m[1] : null;
}

// a song link is only fetched if it is https, carries no credentials or port, and is on a song host
function songUrlAllowed(u) {
  let t;
  try { t = new URL(u); } catch { return false; }
  if (t.protocol !== 'https:' || t.username || t.password || t.port) return false;
  const h = t.hostname.toLowerCase();
  const under = (d) => h === d || h.endsWith('.' + d);
  return under('ngfiles.com') || under('newgrounds.com')
    || h === 'geometrydashfiles.b-cdn.net' || h === 'geometrydashcontent.b-cdn.net';
}

const SONG_INFO_URL = 'https://www.boomlings.com/database/getGJSongInfo.php';
// The game gives up on a request after 5 s, so the metadata lookup gets a short budget of its own.
const SONG_INFO_TIMEOUT_MS = 2500;

function log(level, event, fields) {
  console[level](JSON.stringify({ event, ...fields }));
}

// links to try for a song: the one GD's song server gives (field 10), a link rebuilt from the title, GD's CDN mirror
async function songUrls(id, songInfoFetch) {
  const out = [];
  try {
    const r = await songInfoFetch(SONG_INFO_URL, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': ''},
      body: `songID=${id}&secret=Wmfd2893gb7`,
      signal: AbortSignal.timeout(SONG_INFO_TIMEOUT_MS),
    });
    const body = await r.text();
    const parts = body.split('~|~');
    let name = '', link = '';
    for (let i = 0; i + 1 < parts.length; i += 2) {
      if (parts[i] === '10' && parts[i + 1]) {
        try { link = decodeURIComponent(parts[i + 1]); } catch { link = ''; }
      }
      if (parts[i] === '2') name = parts[i + 1];
    }
    if (link && songUrlAllowed(link)) out.push(link);
    else if (link) log('warn', 'gd_relay_song_link_rejected', { song_id: id });
    log(out.length || name ? 'info' : 'warn', 'gd_relay_song_info', {
      song_id: id, status: r.status, has_link: out.length > 0, has_name: !!name,
      // a non-GD reply (a block page, an error) is told apart from a song GD does not know (-1)
      body_kind: parts.length > 2 ? 'song_info' : body.trim() === '-1' ? 'unknown_song' : 'unexpected',
    });
    const n = Number(id);
    if (!out.length && name && n >= 469775) {
      const clean = name.replace(/ /g, '-').replace(/&/g, 'amp').replace(/</g, 'lt').replace(/>/g, 'gt')
        .replace(/"/g, 'quot').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 26);
      if (clean) out.push(`https://audio.ngfiles.com/${n - n % 1000}/${n}_${clean}.mp3`);
    }
  } catch (e) {
    log('warn', 'gd_relay_song_info_failed', { song_id: id, error_name: e?.name || null, error: e?.message || String(e) });
  }
  const mirror = `https://geometrydashcontent.b-cdn.net/songs/${id}.mp3`;
  if (!out.includes(mirror)) out.push(mirror);
  return out;
}

// GET a song's audio: tries each candidate link in turn and returns the first good response
async function fetchSong(id, upstreamFetch, songInfoFetch) {
  let res = null;
  for (const songUrl of await songUrls(id, songInfoFetch)) {
    const t = new URL(songUrl);
    try {
      res = await upstreamFetch(songUrl, {headers: {'User-Agent': ''}, redirect: 'follow'});
    } catch (e) {
      log('warn', 'gd_relay_song_audio_failed', { song_id: id, host: t.hostname, path: t.pathname, error: e?.message || String(e) });
      res = null;
      continue;
    }
    const type = (res.headers.get('Content-Type') || '').toLowerCase();
    // a 200 HTML page (an error or login page) is not audio
    if (res.ok && !type.startsWith('text/html')) {
      log('info', 'gd_relay_song_audio', { song_id: id, host: t.hostname, path: t.pathname, status: res.status });
      return res;
    }
    log('warn', 'gd_relay_song_audio_rejected', { song_id: id, host: t.hostname, path: t.pathname, status: res.status, content_type: type });
    try { await res.body?.cancel(); } catch {}
  }
  return new Response('song ' + id + ' could not be downloaded from any source\n', {status: 404});
}

// GD's servers stall (5-10 s, then "-1") requests from hosted relays that carry the player's real device id (udid),
// which is past the game's 5 s limit. Requests that only read public data don't need it, so it is dropped from
// these. Anything that writes or is tied to the player (saves, scores, rewards, uploads, likes, accounts) keeps it.
const READ_ONLY_GD = new Set([
  'getGJLevels21.php', 'downloadGJLevel22.php', 'getGJDailyLevel.php', 'getGJContentStatus.php',
  'getCustomContentURL.php', 'getGJSongInfo.php', 'getGJComments21.php', 'getGJCommentHistory.php',
  'getGJAccountComments20.php', 'getGJUserInfo20.php', 'getGJUsers20.php', 'getGJScores20.php',
  'getGJLevelScores211.php', 'getGJLevelScoresPlat.php', 'getGJMapPacks21.php', 'getGJGauntlets21.php',
  'getGJLevelLists.php', 'getGJTopArtists.php',
]);

function dropsUdid(target) {
  if (!target) return false;
  const h = target.hostname.toLowerCase();
  if (h !== 'boomlings.com' && !h.endsWith('.boomlings.com')) return false;
  return READ_ONLY_GD.has(target.pathname.split('/').pop());
}

function withoutUdid(body) {
  const text = new TextDecoder().decode(body);
  return text.split('&').filter((p) => !p.startsWith('udid=')).join('&');
}

// Chests (getGJRewards) and quests (getGJChallenges) need a device id, and GD stalls the player's real one from a
// hosted relay (12 s for a chest request). So GD gets a stand-in id derived from the real one (the same player
// always gets the same one), and the reply, which carries the id back, is given the real id again and re-signed
// the way GD signs it: 5 characters, base64url(XOR(fields, key)), "|", sha1(encoded part + salt).
const STAND_IN = {
  'getGJRewards.php': { key: '59182', salt: 'pC26fpYaQCtg' },
  'getGJChallenges.php': { key: '19847', salt: 'oC36fpYaPtdg' },
};

function standInKind(target) {
  if (!target) return null;
  const h = target.hostname.toLowerCase();
  if (h !== 'boomlings.com' && !h.endsWith('.boomlings.com')) return null;
  return STAND_IN[target.pathname.split('/').pop()] || null;
}

async function digest(alg, s) {
  return new Uint8Array(await crypto.subtle.digest(alg, new TextEncoder().encode(s)));
}

async function standInUdid(real) {
  return 'S1' + Array.from(await digest('SHA-256', 'gd-web-relay:' + real), (b) => b % 10).join('').slice(0, 19);
}

function xorText(s, key) {
  let out = '';
  for (let i = 0; i < s.length; i++) out += String.fromCharCode(s.charCodeAt(i) ^ key.charCodeAt(i % key.length));
  return out;
}

// Puts the real id back into GD's reply. Anything not in the expected shape is returned unchanged.
async function restoreUdid(reply, real, standIn, { key, salt }) {
  const bar = reply.indexOf('|');
  if (bar < 6) return reply;
  const head = reply.slice(0, 5);
  let fields;
  try {
    fields = xorText(atob(reply.slice(5, bar).replace(/-/g, '+').replace(/_/g, '/')), key).split(':');
  } catch { return reply; }
  if (fields[3] !== standIn) return reply;
  fields[3] = real;
  const encoded = btoa(xorText(fields.join(':'), key)).replace(/\+/g, '-').replace(/\//g, '_');
  const sig = Array.from(await digest('SHA-1', encoded + salt), (b) => b.toString(16).padStart(2, '0')).join('');
  return head + encoded + '|' + sig;
}

function text(status, body) {
  return new Response(body, {status, headers: {...CORS, 'Content-Type': 'text/plain'}});
}

// songInfoFetch: how GD's song-info endpoint is reached (by default the same way as everything else).
export function createRelay(upstreamFetch = fetch, {songInfoFetch = upstreamFetch} = {}) {
  return {
    async fetch(request) {
      const startedAt = Date.now();
      const requestId = crypto.randomUUID();
      const incoming = new URL(request.url);
      const url = incoming.searchParams.get('url');
      let target = null;
      try { if (url) target = new URL(url); } catch {}
      console.info(JSON.stringify({ event: 'gd_relay_request_start', request_id: requestId, method: request.method, target_host: target?.hostname || null, target_path: target?.pathname || null }));

      if (request.method === 'OPTIONS') {
        console.info(JSON.stringify({ event: 'gd_relay_request_complete', request_id: requestId, status: 204, duration_ms: Date.now() - startedAt }));
        return new Response(null, {status: 204, headers: CORS});
      }
      const resolve = incoming.searchParams.get('resolve');
      if (resolve !== null && request.method === 'GET') return resolveShort(resolve, upstreamFetch);
      if (!url) {
        console.info(JSON.stringify({ event: 'gd_relay_request_complete', request_id: requestId, status: 200, duration_ms: Date.now() - startedAt }));
        return text(200, 'gd-relay is running. Use /?url=<encoded URL>.\n');
      }
      const geode = !allowed(url) && geodeAllowed(url);
      if (!allowed(url) && !geode) {
        console.warn(JSON.stringify({ event: 'gd_relay_request_blocked', request_id: requestId, status: 403, target_host: target?.hostname || null }));
        return text(403, 'gd-relay only forwards Geometry Dash servers\n');
      }

      let res;
      try {
        const kind = request.method === 'POST' ? standInKind(target) : null;
        if (geode) {
          // GitHub's API refuses requests without a User-Agent; Accept picks raw release assets
          const headers = {'User-Agent': 'gd-web-geode'};
          if (request.headers.get('Accept')) headers.Accept = request.headers.get('Accept');
          if (request.method === 'POST') headers['Content-Type'] = request.headers.get('Content-Type') || 'application/json';
          res = await upstreamFetch(url, {method: request.method === 'POST' ? 'POST' : 'GET', headers, redirect: 'follow',
            body: request.method === 'POST' ? await request.arrayBuffer() : undefined});
        } else if (kind) {
          const body = new TextDecoder().decode(await request.arrayBuffer());
          const m = body.match(/(?:^|&)udid=([^&]*)/);
          const real = m ? decodeURIComponent(m[1]) : '';
          const standIn = real ? await standInUdid(real) : '';
          const upstream = await upstreamFetch(url, {
            method: 'POST',
            headers: {'Content-Type': request.headers.get('Content-Type') || 'application/x-www-form-urlencoded', 'User-Agent': ''},
            body: real ? body.replace(m[0], m[0].replace(m[1], standIn)) : body,
          });
          const reply = await upstream.text();
          res = new Response(real ? await restoreUdid(reply, real, standIn, kind) : reply,
            {status: upstream.status, headers: {'Content-Type': upstream.headers.get('Content-Type') || 'text/plain'}});
        } else if (request.method === 'POST') {
          res = await upstreamFetch(url, {
            method: 'POST',
            headers: {'Content-Type': request.headers.get('Content-Type') || 'application/x-www-form-urlencoded', 'User-Agent': ''},
            body: dropsUdid(target) ? withoutUdid(await request.arrayBuffer()) : await request.arrayBuffer(),
          });
        } else {
          const id = songId(url);
          res = id ? await fetchSong(id, upstreamFetch, songInfoFetch)
            : await upstreamFetch(url, {headers: {'User-Agent': ''}, redirect: 'follow'});
        }
      } catch (e) {
        console.error(JSON.stringify({ event: 'gd_relay_request_error', request_id: requestId, target_host: target?.hostname || null, duration_ms: Date.now() - startedAt, error: e.message }));
        return text(502, 'upstream error: ' + e.message + '\n');
      }

      const responseContentType = res.headers.get('Content-Type') || 'application/octet-stream';
      const responseContentLength = res.headers.get('Content-Length');
      let responsePreview = null;

      // Log a short preview only for small, text-based GD API responses.
      // Never log arbitrary responses or large level payloads.
      const isDiagnosticEndpoint = /\/(?:getGJDailyLevel|getGJLevels21)\.php$/i.test(target?.pathname || '');
      const declaredLength = responseContentLength === null ? null : Number(responseContentLength);
      if (isDiagnosticEndpoint && responseContentType.toLowerCase().includes('text') &&
          declaredLength !== null && Number.isFinite(declaredLength) &&
          declaredLength >= 0 && declaredLength <= 16384) {
        try {
          responsePreview = (await res.clone().text()).slice(0, 100);
        } catch {
          responsePreview = '[preview unavailable]';
        }
      }

      console.info(JSON.stringify({
        event: 'gd_relay_response_details',
        request_id: requestId,
        target_path: target?.pathname || null,
        response_status: res.status,
        response_content_type: responseContentType,
        response_content_length: responseContentLength,
        response_preview: responsePreview,
      }));
      console.info(JSON.stringify({ event: 'gd_relay_request_complete', request_id: requestId, status: res.status, target_host: target?.hostname || null, duration_ms: Date.now() - startedAt }));

      const headers = new Headers(CORS);
      headers.set('Content-Type', responseContentType);
      // Do not forward Content-Length: upstream fetch implementations may transparently
      // decompress the body, making the original length incorrect for the forwarded stream.
      return new Response(res.body, {status: res.status, headers});
    },
  };
}
export default createRelay();
