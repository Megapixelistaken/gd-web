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

// newgrounds.com/audio/download/<id> refuses non-browser clients; returns the song id for that route
function songId(u) {
  const m = u.match(/^https?:\/\/(?:www\.)?newgrounds\.com\/audio\/download\/(\d+)/);
  return m ? m[1] : null;
}

// links to try for a song: the one GD's song server gives (field 10), a link rebuilt from the title, GD's CDN mirror
async function songUrls(id, upstreamFetch) {
  const out = [];
  try {
    const r = await upstreamFetch('https://www.boomlings.com/database/getGJSongInfo.php', {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': ''},
      body: `songID=${id}&secret=Wmfd2893gb7`,
    });
    const parts = (await r.text()).split('~|~');
    let name = '';
    for (let i = 0; i + 1 < parts.length; i += 2) {
      if (parts[i] === '10' && parts[i + 1]) out.push(decodeURIComponent(parts[i + 1]));
      if (parts[i] === '2') name = parts[i + 1];
    }
    const n = Number(id);
    if (!out.length && name && n >= 469775) {
      const clean = name.replace(/ /g, '-').replace(/&/g, 'amp').replace(/</g, 'lt').replace(/>/g, 'gt')
        .replace(/"/g, 'quot').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 26);
      if (clean) out.push(`https://audio.ngfiles.com/${n - n % 1000}/${n}_${clean}.mp3`);
    }
  } catch {}
  const mirror = `https://geometrydashcontent.b-cdn.net/songs/${id}.mp3`;
  if (!out.includes(mirror)) out.push(mirror);
  return out;
}

function text(status, body) {
  return new Response(body, {status, headers: {...CORS, 'Content-Type': 'text/plain'}});
}

export function createRelay(upstreamFetch = fetch) {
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
      if (!url) {
        console.info(JSON.stringify({ event: 'gd_relay_request_complete', request_id: requestId, status: 200, duration_ms: Date.now() - startedAt }));
        return text(200, 'gd-relay is running. Use /?url=<encoded URL>.\\n');
      }
      if (!allowed(url)) {
        console.warn(JSON.stringify({ event: 'gd_relay_request_blocked', request_id: requestId, status: 403, target_host: target?.hostname || null }));
        return text(403, 'gd-relay only forwards Geometry Dash servers\\n');
      }

      let res;
      try {
        if (request.method === 'POST') {
          res = await upstreamFetch(url, {
            method: 'POST',
            headers: {'Content-Type': request.headers.get('Content-Type') || 'application/x-www-form-urlencoded', 'User-Agent': ''},
            body: await request.arrayBuffer(),
          });
        } else {
          const id = songId(url);
          res = await upstreamFetch(url, {headers: {'User-Agent': ''}, redirect: 'follow'});
          if (id) {
            for (const songUrl of await songUrls(id, upstreamFetch)) {
              res = await upstreamFetch(songUrl, {headers: {'User-Agent': ''}});
              if (res.ok) break;
            }
          }
        }
      } catch (e) {
        console.error(JSON.stringify({ event: 'gd_relay_request_error', request_id: requestId, target_host: target?.hostname || null, duration_ms: Date.now() - startedAt, error: e.message }));
        return text(502, 'upstream error: ' + e.message + '\\n');
      }

      const responseContentType = res.headers.get('Content-Type') || 'application/octet-stream';
      const responseContentLength = res.headers.get('Content-Length');
      let responsePreview = null;

      // Log a short preview only for small, text-based GD API responses.
      // Never log arbitrary responses or large level payloads.
      const isDiagnosticEndpoint = /\\/(?:getGJDailyLevel|getGJLevels21)\\.php$/i.test(target?.pathname || '');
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
