// The relay on Cloudflare Workers. Notes are kept in a Durable Object, which comes with its own small database
// on the free plan, so there is no separate storage service to sign up for. Everything else is in ./core.js.
import { DurableObject } from 'cloudflare:workers';
import { makeRelay } from './core.js';
import { boxSetup, boxRun } from './box-sql.js';

// One object holds all the notes. Requests to it are handled one at a time, so two devices never see half a change.
export class Box extends DurableObject {
  constructor(ctx, env) { super(ctx, env); boxSetup(ctx.storage.sql); }
  run(ops) { return boxRun(this.ctx.storage.sql, ops); }
}

const PAGE = '<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>Vault Notes relay</title><body style="font-family:system-ui;max-width:34rem;margin:3rem auto;padding:0 1rem"><h1>Vault Notes relay</h1><p>A meeting point that lets two devices running Vault Notes find each other. It holds small, encrypted, short-lived notes and nothing else.</p><p><a href="/api/box">Check that it is running</a></p></body></html>';
let relay = null;      // made once per running copy, so its flood brake remembers between requests

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/api/box') return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    if (!relay) relay = makeRelay({
      store: { run: ops => env.BOX.get(env.BOX.idFromName('notes')).run(ops) },
      origins: () => (env.ALLOW_ORIGIN || 'https://cobalt1564.github.io').split(',').map(s => s.trim()).filter(Boolean),
      ready: () => !!env.BOX,
    });
    return relay(request, request.headers.get('cf-connecting-ip'));
  },
};
