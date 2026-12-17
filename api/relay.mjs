// Vercel-hosted GD relay. Webshare credentials are read only from Vercel env vars.
import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { createRelay, geodeAllowed, shortLink } from '../gd-relay-worker/worker.mjs';

const webshareApiKey = process.env.WEBSHARE_API_KEY;
const websharePlanId = process.env.WEBSHARE_PLAN_ID;
let cachedProxies = [];
let cacheExpiresAt = 0;
let listRequest = null;
let nextProxy = 0;
const agents = new Map();

async function loadProxies() {
  if (!webshareApiKey) return [];
  if (cachedProxies.length && Date.now() < cacheExpiresAt) return cachedProxies;
  if (!listRequest) {
    listRequest = (async () => {
      const proxies = [];
      let pageUrl = new URL('https://proxy.webshare.io/api/v2/proxy/list/');
      pageUrl.searchParams.set('mode', 'direct');
      pageUrl.searchParams.set('page', '1');
      pageUrl.searchParams.set('page_size', '100');
      if (websharePlanId) pageUrl.searchParams.set('plan_id', websharePlanId);

      // Follow Webshare pagination, but never forward the API key to an unexpected host.
      while (pageUrl) {
        if (pageUrl.hostname !== 'proxy.webshare.io' ||
            !pageUrl.pathname.startsWith('/api/v2/proxy/list/')) {
          throw new Error('Webshare returned an unexpected pagination URL');
        }
        // Webshare's documented API examples use Authorization only.
        const response = await fetch(pageUrl, {
          headers: { 'Authorization': 'Token ' + webshareApiKey },
        });
        if (!response.ok) {
          throw new Error('Webshare Proxy List API failed (' + response.status + ')');
        }
        const data = await response.json();
        if (!Array.isArray(data.results)) {
          throw new Error('Webshare Proxy List API returned an unexpected response');
        }
        for (const item of data.results) {
          if (!item || item.valid === false || !item.proxy_address || !item.port ||
              !item.username || !item.password) continue;
          const port = Number(item.port);
          if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
          proxies.push({
            host: String(item.proxy_address),
            port: String(port),
            username: String(item.username),
            password: String(item.password),
          });
        }
        pageUrl = data.next ? new URL(data.next) : null;
      }
      if (!proxies.length) throw new Error('Webshare API returned no usable direct proxies');
      cachedProxies = proxies;
      cacheExpiresAt = Date.now() + 5 * 60 * 1000;
      console.info(JSON.stringify({ event: 'gd_relay_webshare_list_loaded', proxy_count: proxies.length, cache_ttl_seconds: 300 }));
      return cachedProxies;
    })().finally(() => { listRequest = null; });
  }
  return listRequest;
}

async function fetchUpstream(input, init = {}) {
  const target = new URL(input);
  const startedAt = Date.now();
  // Geode mode's requests (mod index, logos, bindings) don't need GD's proxies
  // so do short-link lookups (only a redirect is read)
  if (!webshareApiKey || geodeAllowed(target.href) || shortLink(target.href)) {
    console.info(JSON.stringify({ event: 'gd_relay_upstream_start', method: init.method || 'GET', host: target.hostname, path: target.pathname, proxy: false }));
    try {
      const response = await fetch(input, init);
      console.info(JSON.stringify({ event: 'gd_relay_upstream_complete', method: init.method || 'GET', host: target.hostname, path: target.pathname, status: response.status, duration_ms: Date.now() - startedAt, proxy: false }));
      return response;
    } catch (error) {
      console.error(JSON.stringify({ event: 'gd_relay_upstream_error', method: init.method || 'GET', host: target.hostname, path: target.pathname, duration_ms: Date.now() - startedAt, proxy: false, error: error.message }));
      throw error;
    }
  }
  const proxies = await loadProxies();
  // Retry only transport-level failures (for example, a proxy connection failing).
  // HTTP responses, including 4xx/5xx, are returned as-is and are never retried.
  const maxAttempts = Math.min(3, proxies.length);
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const proxyIndex = nextProxy++ % proxies.length;
    const proxy = proxies[proxyIndex];
    const proxyUrl = 'http://' + encodeURIComponent(proxy.username) + ':' +
      encodeURIComponent(proxy.password) + '@' + proxy.host + ':' + proxy.port;
    let agent = agents.get(proxyUrl);
    if (!agent) {
      agent = new ProxyAgent(proxyUrl);
      agents.set(proxyUrl, agent);
    }

    console.info(JSON.stringify({
      event: attempt === 1 ? 'gd_relay_upstream_start' : 'gd_relay_upstream_retry',
      method: init.method || 'GET',
      host: target.hostname,
      path: target.pathname,
      proxy: true,
      proxy_index: proxyIndex,
      attempt,
      max_attempts: maxAttempts,
    }));

    try {
      // Use undici's fetch with undici's ProxyAgent. Mixing this dispatcher with
      // Node's global fetch can fail on newer Node runtimes due to incompatible
      // internal dispatcher handler interfaces.
      const response = await undiciFetch(input, { ...init, dispatcher: agent });
      console.info(JSON.stringify({
        event: 'gd_relay_upstream_complete',
        method: init.method || 'GET',
        host: target.hostname,
        path: target.pathname,
        status: response.status,
        duration_ms: Date.now() - startedAt,
        proxy: true,
        proxy_index: proxyIndex,
        attempt,
      }));
      return response;
    } catch (error) {
      lastError = error;
      const cause = error?.cause;
      console.error(JSON.stringify({
        event: 'gd_relay_upstream_error',
        method: init.method || 'GET',
        host: target.hostname,
        path: target.pathname,
        duration_ms: Date.now() - startedAt,
        proxy: true,
        proxy_index: proxyIndex,
        attempt,
        max_attempts: maxAttempts,
        error_name: error?.name || null,
        error_code: error?.code || null,
        cause_name: cause?.name || null,
        cause_code: cause?.code || null,
        cause_message: typeof cause?.message === 'string' ? cause.message.slice(0, 300) : null,
        error: error?.message || 'Unknown fetch error',
      }));
      if (attempt < maxAttempts) {
        console.warn(JSON.stringify({
          event: 'gd_relay_upstream_retry_scheduled',
          method: init.method || 'GET',
          host: target.hostname,
          path: target.pathname,
          failed_proxy_index: proxyIndex,
          next_attempt: attempt + 1,
        }));
      }
    }
  }

  throw lastError || new Error('All configured proxy connection attempts failed');
}

const relay = createRelay(fetchUpstream);
const handle = async request => {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const incoming = new URL(request.url);
  console.info(JSON.stringify({ event: 'gd_relay_request_start', request_id: requestId, method: request.method, path: incoming.pathname, has_target: incoming.searchParams.has('url') }));
  try {
    const response = await relay.fetch(request);
    console.info(JSON.stringify({ event: 'gd_relay_request_complete', request_id: requestId, method: request.method, status: response.status, duration_ms: Date.now() - startedAt }));
    return response;
  } catch (error) {
    console.error(JSON.stringify({ event: 'gd_relay_request_error', request_id: requestId, method: request.method, duration_ms: Date.now() - startedAt, error: error.message }));
    throw error;
  }
};
export const GET = handle, POST = handle, OPTIONS = handle;
