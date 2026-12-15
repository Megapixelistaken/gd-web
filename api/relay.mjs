// Vercel-hosted GD relay. If WEBSHARE_PROXY_LIST_URL is configured, upstream
// requests use one of the private Webshare HTTP proxies. The download URL is a
// credential: keep it in Vercel Environment Variables, never in source control.
import { ProxyAgent } from 'undici';
import { createRelay } from '../gd-relay-worker/worker.mjs';

const downloadUrl = process.env.WEBSHARE_PROXY_LIST_URL;
let cachedProxies = [];
let cacheExpiresAt = 0;
let listRequest = null;
let nextProxy = 0;
const agents = new Map();

async function loadProxies() {
  if (!downloadUrl) return [];
  if (cachedProxies.length && Date.now() < cacheExpiresAt) return cachedProxies;
  if (!listRequest) {
    listRequest = (async () => {
      const response = await fetch(downloadUrl, { headers: { 'Accept': 'text/plain' } });
      if (!response.ok) throw new Error('Webshare proxy list download failed (' + response.status + ')');
      const lines = (await response.text()).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const parsed = lines.map(line => {
        const match = line.match(/^([^:]+):(\d+):([^:]+):(.+)$/):(\\d+):([^:]+):(.+)$/);
        if (!match) return null;
        const [, host, port, username, password] = match;
        if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return null;
        return { host, port, username, password };
      }).filter(Boolean);
      if (!parsed.length) throw new Error('Webshare returned no usable proxy entries');
      cachedProxies = parsed;
      cacheExpiresAt = Date.now() + 5 * 60 * 1000;
      return cachedProxies;
    })().finally(() => { listRequest = null; });
  }
  return listRequest;
}

async function fetchUpstream(input, init = {}) {
  const target = new URL(input);
  const startedAt = Date.now();
  if (!downloadUrl) {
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
  const proxyIndex = nextProxy++ % proxies.length;
  const proxy = proxies[proxyIndex];
  const proxyUrl = 'http://' + encodeURIComponent(proxy.username) + ':' +
    encodeURIComponent(proxy.password) + '@' + proxy.host + ':' + proxy.port;
  let agent = agents.get(proxyUrl);
  if (!agent) {
    agent = new ProxyAgent(proxyUrl);
    agents.set(proxyUrl, agent);
  }
  console.info(JSON.stringify({ event: 'gd_relay_upstream_start', method: init.method || 'GET', host: target.hostname, path: target.pathname, proxy: true, proxy_index: proxyIndex }));
  const startedAtProxy = Date.now();
  try {
    const response = await fetch(input, { ...init, dispatcher: agent });
    console.info(JSON.stringify({ event: 'gd_relay_upstream_complete', method: init.method || 'GET', host: target.hostname, path: target.pathname, status: response.status, duration_ms: Date.now() - startedAtProxy, proxy: true, proxy_index: proxyIndex }));
    return response;
  } catch (error) {
    console.error(JSON.stringify({ event: 'gd_relay_upstream_error', method: init.method || 'GET', host: target.hostname, path: target.pathname, duration_ms: Date.now() - startedAtProxy, proxy: true, proxy_index: proxyIndex, error: error.message }));
    throw error;
  }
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
