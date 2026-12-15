// The relay (gd-relay-worker/worker.mjs) as a Vercel Function at /api/relay. GD's servers refuse requests from
// Cloudflare, so the site sends its requests to GD's servers here; Vercel doesn't run on Cloudflare.
import relay from '../gd-relay-worker/worker.mjs';
const handle = (request) => relay.fetch(request);
export const GET = handle, POST = handle, OPTIONS = handle;
