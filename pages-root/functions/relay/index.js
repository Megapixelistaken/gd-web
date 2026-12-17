// The relay (gd-relay-worker/worker.mjs) as a Pages Function, served by the game's own site at /relay.
// GD's servers answer Cloudflare with a block page, so the song-info lookup (which gives the song's audio link)
// goes through the relay on Vercel. Only that one fixed endpoint is sent there.
import { createRelay } from '../../../gd-relay-worker/worker.mjs';

const VERCEL_RELAY = 'https://gd-web-chi.vercel.app/api/relay';
const songInfoFetch = (url, init) => fetch(VERCEL_RELAY + '?url=' + encodeURIComponent(url), init);
const relay = createRelay(fetch, { songInfoFetch });

export const onRequest = (ctx) => relay.fetch(ctx.request);
