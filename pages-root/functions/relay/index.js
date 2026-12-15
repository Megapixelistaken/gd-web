// The relay (gd-relay-worker/worker.js) as a Pages Function, served by the game's own site at /relay.
import relay from '../../../gd-relay-worker/worker.js';
export const onRequest = (ctx) => relay.fetch(ctx.request);
