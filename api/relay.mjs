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
      const lines = (await response.text()).split(/\\r?\\n/).map(line => line.trim()).filter(Boolean);
      const parsed = lines.map(line => {
        const match = line.match(/^([^:]+):(\\d+):([^:]+):(.+)$/);
        if (!match) return null;
        const [, host, port, username, password] = match;
        if (!/^\\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return null;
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
  if (!downloadUrl) return fetch(input, init);
  const proxies = await loadProxies();
  const proxy = proxies[nextProxy++ % proxies.length];
  const proxyUrl = 'http://' + encodeURIComponent(proxy.username) + ':' +
    encodeURIComponent(proxy.password) + '@' + proxy.host + ':' + proxy.port;
  let agent = agents.get(proxyUrl);
  if (!agent) {
    agent = new ProxyAgent(proxyUrl);
    agents.set(proxyUrl, agent);
  }
  return fetch(input, { ...init, dispatcher: agent });
}

const relay = createRelay(fetchUpstream);
const handle = request => relay.fetch(request);
export const GET = handle, POST = handle, OPTIONS = handle;
