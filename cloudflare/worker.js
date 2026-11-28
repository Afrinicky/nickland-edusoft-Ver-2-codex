// Nickland Edusoft Cloud — the Worker in front of the container.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// Deliberately almost nothing. The product is the FastAPI service in the
// container; this starts it, waits for it to answer, and forwards the request.
// Every rule about who may do what — the platform key, a school's sessions, a
// device's token, the rate limits, the tenant isolation — is in the service,
// where it is tested. A Worker that re-decided any of it would be a second
// implementation of the same rules, and the two would disagree one day.
//
// ── Why a container and not a Worker ────────────────────────────────────────
//
// Workers run JavaScript in V8. The service is Python, and it talks to Neon
// over a Postgres connection, which is raw TCP. Neither is available there.
// Rewriting the platform in JavaScript against D1 would mean giving up
// Postgres, the schema-per-school isolation it provides, and the fact that the
// cloud and the desktop share one generated schema — which is what keeps the
// two halves of the product the same product.
//
// ── Why one instance ───────────────────────────────────────────────────────
//
// A container is billed on provisioned memory and disk for every hour it is
// awake, so instances are not free to leave running. One instance serves every
// school, and the schools are kept apart in Postgres rather than by having a
// machine each — see the note in wrangler.jsonc. `getByName` with a constant
// is how you address one instance; a pool would be a list of names here.

import { DurableObject } from 'cloudflare:workers';

// The port uvicorn listens on inside the image (cloud-python/Dockerfile).
const PORT = 8080;

// How long the container may sit idle before it is allowed to stop.
//
// A school's office is busy in bursts — registration, then nothing for twenty
// minutes, then fees. Ten minutes rides out the gaps, and a morning of use
// keeps it awake throughout. A cold start is 1 to 3 seconds, which is a pause
// on the first screen of the day and nothing after it.
//
// It is also what keeps Neon's compute allowance intact on the free plan: the
// pool closes its connections when the container stops, Neon suspends five
// minutes later, and the hours it was asleep are hours nobody is billed for.
// Holding the container awake around the clock would quietly spend a month's
// Neon compute in a fortnight. See docs/CLOUDFLARE.md.
const IDLE_MINUTES = 10;

// How long to wait for uvicorn to bind and answer /health on a cold start.
// 100 attempts at 200ms is twenty seconds — generous against a 1-3 second
// cold start, because the alternative to waiting is a 502 on somebody's
// first request of the morning.
const READY_ATTEMPTS = 100;
const READY_INTERVAL_MS = 200;

export class EdusoftCloud extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.container = ctx.container;
    this.ready = null;
  }

  async fetch(request) {
    try {
      await this.ensureRunning();
    } catch (e) {
      // Say which half failed. "502" on its own has had people restarting
      // databases that were fine.
      return new Response(
        `The Edusoft service did not start: ${e && e.message ? e.message : e}`,
        { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '5' } });
    }
    return this.container.getTcpPort(PORT).fetch(request);
  }

  /** Start the container if it is not running, and do not start it twice.
   *
   *  Two requests arriving together on a cold start is the normal case — a
   *  browser opens six connections — so the promise is cached rather than the
   *  start being attempted once per request.
   */
  ensureRunning() {
    if (this.container.running) return Promise.resolve();
    if (this.ready) return this.ready;
    this.ready = this.start().finally(() => { this.ready = null; });
    return this.ready;
  }

  async start() {
    this.container.start({
      image: this.container.images.base,
      // 1 GiB and a quarter of a vCPU. `lite` (256 MiB) does not hold a Python
      // interpreter, uvicorn and a psycopg pool with any room, and a container
      // stopped for running out of memory takes the request with it — there is
      // no swap.
      instance: 'basic',
      // Needed, and the one thing here that is not obvious. The service
      // connects to Neon over TCP on 5432, and with this false only HTTP and
      // HTTPS that an intercept handles may leave the container — a Postgres
      // connection would simply fail to resolve. There is no way to allow one
      // raw TCP host and nothing else, so this is open and the credential is
      // what protects the database.
      enableInternet: true,
      env: {
        PORT: String(PORT),
        WEB_CONCURRENCY: this.env.WEB_CONCURRENCY || '1',
        // Everything else — DATABASE_URL and the secrets — is read from the
        // Worker's own environment, which is where `wrangler secret put` puts
        // it. Listed explicitly rather than spread, so a secret cannot reach
        // the container by accident and one that is missing is visible here.
        DATABASE_URL: this.env.DATABASE_URL || '',
        PORTAL_SECRET: this.env.PORTAL_SECRET || '',
        PLATFORM_ADMIN_KEY: this.env.PLATFORM_ADMIN_KEY || '',
        LICENCE_SIGNING_KEY: this.env.LICENCE_SIGNING_KEY || '',
        LICENCE_SIGNING_KEY_PREVIOUS: this.env.LICENCE_SIGNING_KEY_PREVIOUS || '',
        BILLING_CRON_SECRET: this.env.BILLING_CRON_SECRET || '',
        PORTAL_BASE_DOMAIN: this.env.PORTAL_BASE_DOMAIN || '',
        PUBLIC_SITE_DOMAIN: this.env.PUBLIC_SITE_DOMAIN || '',
        CONSOLE_DOMAIN: this.env.CONSOLE_DOMAIN || '',
        PLATFORM_PAYSTACK_SECRET: this.env.PLATFORM_PAYSTACK_SECRET || '',
        PLATFORM_PAYSTACK_PUBLIC: this.env.PLATFORM_PAYSTACK_PUBLIC || '',
      },
    });

    this.container.setInactivityTimeout(IDLE_MINUTES * 60 * 1000);

    // Wait for the service's own health route rather than for the port to
    // accept a connection. uvicorn binds before the application has built its
    // routes and read its configuration, so a port that is open is not yet a
    // service that can answer.
    const port = this.container.getTcpPort(PORT);
    let last = null;
    for (let i = 0; i < READY_ATTEMPTS; i++) {
      try {
        const res = await port.fetch('http://container/health');
        if (res.ok) return;
        last = `health answered ${res.status}`;
      } catch (e) {
        last = (e && e.message) || String(e);
      }
      await new Promise(r => setTimeout(r, READY_INTERVAL_MS));
    }
    throw new Error(last || 'it never answered /health');
  }
}

export default {
  async fetch(request, env) {
    // One instance, addressed by a constant name. See the note above.
    return env.EDUSOFT.getByName('cloud').fetch(request);
  },

  /** The two scheduled jobs the service needs, run by Cloudflare rather than
   *  by a separate cron service holding a key.
   *
   *  Both are POSTs the service already exposes and already authenticates with
   *  BILLING_CRON_SECRET, so this adds no new way in: it is the same route a
   *  curl from a cron box would call.
   *
   *  Add to wrangler.jsonc when the schedules are wanted:
   *    "triggers": { "crons": ["23 * * * *", "23 2 * * *"] }
   *  The hourly one pushes whatever text messages a school has queued; the
   *  nightly one is the billing run. Neither does anything for a school that
   *  has not configured them, so both are safe to schedule before anybody has.
   *
   *  Hourly rather than every ten minutes on purpose: each firing wakes the
   *  container, and a ten-minute schedule against a ten-minute idle timeout
   *  means it never sleeps. See the note in wrangler.jsonc.
   */
  async scheduled(event, env, ctx) {
    const secret = env.BILLING_CRON_SECRET;
    if (!secret) return;                    // not configured: nothing to run
    const nightly = event.cron === '23 2 * * *';
    const path = nightly
      ? '/api/v1/admin/cron/billing-run'
      : '/api/v1/admin/cron/notifications';
    const stub = env.EDUSOFT.getByName('cloud');
    ctx.waitUntil(stub.fetch(new Request(`http://cloud${path}`, {
      method: 'POST',
      headers: { 'x-cron-key': secret },
    })).catch(() => { /* the next firing tries again */ }));
  },
};
