# The cloud, on Cloudflare

**Nickland EduSoft · Copyright © 2026 Nickland Sales**

How the service runs on Cloudflare, what it costs, and the hosting decisions
worth making before the first school is enrolled. Figures are from Cloudflare's
and Neon's own pricing pages, read 28 November 2026; both move, so re-check
before committing.

---

## 1. Why a container and not a Worker

Workers run JavaScript in V8. The service is FastAPI, and it talks to Neon over
a Postgres connection, which is raw TCP. Neither is available there.

So it runs as a **Cloudflare Container**: the same image Fly and Render build,
fronted by a small Worker that starts it, waits for `/health`, and forwards
every request. `cloudflare/worker.js` is the whole of that Worker and does
nothing else — every rule about who may do what stays in the service, where it
is tested.

Rewriting the platform in JavaScript against D1 is the alternative, and §5 is
about why not.

**Cloudflare Containers need the Workers Paid plan, $5/month.** They are not on
the free plan.

---

## 2. One container, not one per school

This reverses an earlier plan, and the reason is arithmetic.

Memory and disk are billed on **provisioned size for every hour an instance is
awake**; only CPU is billed on use. One always-awake `basic` instance (1 GiB,
¼ vCPU, 4 GB disk) is therefore:

| | provisioned × 730h | included | over | cost |
|---|---|---|---|---|
| Memory | 730 GiB-h | 25 GiB-h | 705 | ≈ $6.35 |
| Disk | 2,920 GB-h | 200 GB-h | 2,720 | ≈ $0.69 |
| CPU | billed on use only | 375 vCPU-min | light | ≈ $1 |

So about **$13/month all in** — $5 plan plus ~$8 of resources — for one
instance serving every school. Fifty instances would be fifty times the
resource half: **over $350/month**, for a service whose real load is a few
hundred people.

And the isolation that plan was buying does not depend on it. Every school is
its own Postgres schema with `search_path` pinned to it and `public` left out,
so two schools are never in the same table — the isolation is structural, in
the database, not a machine each (`cloud-python/app/school/db.py`). The
container holds no school data at all; its disk is reset to the image contents
every time it sleeps.

**Revisit when** one instance is actually the bottleneck: sustained CPU at the
instance ceiling, or Neon's connection pool saturated. Then the move is a
larger instance first (`standard-1`, `standard-2`), and a small fixed pool of
named instances second — not an instance per school.

---

## 3. Ten-minute idle timeout, not always warm

`cloudflare/worker.js` sets `setInactivityTimeout(10 minutes)`. A cold start is
1–3 seconds, so this is a pause on the first screen of the day and nothing
after it; a school's office works in bursts and ten minutes rides out the gaps.

The second reason matters more, and it is the one that would have cost money
quietly: **holding the container awake around the clock keeps Neon's compute
awake too.** The pool closes its connections when the container stops, Neon
suspends five minutes later, and the hours it slept are hours nobody is billed
for. Neon's free plan allows 100 compute-hours per project per month; a
permanently-open pool would spend that in about a fortnight and then suspend
the database until the next billing period.

---

## 4. Setting it up

Everything below is once, in order.

### 4.1 Neon — choose the region first

**Region before anything else.** Every screen in this application is many small
queries and each is a round trip: measured at about 100 ms per screen in-region
against over two seconds across a continent. For Ghana, pick the Neon region
with the shortest hop — Frankfurt is usually it — and do not change it later,
because changing it means migrating the data.

Create the project, then copy the **pooled** connection string with
`?sslmode=require`.

### 4.2 Cloudflare

```sh
npx wrangler@4 login
```

Wrangler is deliberately not a dependency of this repository — it is an
operations tool, not part of the desktop application every developer installs
— so `npx wrangler@4` is the form used throughout: it pins the major version
without adding a second toolchain to `package.json`.

Then the secrets. The service refuses to boot without the first two, by design:

```sh
npx wrangler@4 secret put DATABASE_URL          # the pooled Neon string
npx wrangler@4 secret put PORTAL_SECRET         # openssl rand -hex 32
npx wrangler@4 secret put PLATFORM_ADMIN_KEY    # 24+ chars; the only key that can enrol a school
npx wrangler@4 secret put LICENCE_SIGNING_KEY   # see below
npx wrangler@4 secret put BILLING_CRON_SECRET   # openssl rand -hex 24
```

`LICENCE_SIGNING_KEY` signs the offline licences. Generate it with:

```sh
python3 -c "import sys;sys.path.insert(0,'cloud-python');from app.billing.licence import generate_key;print(generate_key())"
```

Leave it unset and the service generates one and keeps it in the database —
which works, and means anyone with the database could sign licences.
**Changing it later invalidates every licence already issued**, so set it now
and keep it.

Then the non-secret settings, in the Cloudflare dashboard or as `vars`:

| | |
|---|---|
| `PORTAL_BASE_DOMAIN` | `edusoft.gh` — gives every school `<id>.edusoft.gh`. **Set this before the first school**, not after: without it a school has no address of its own. |
| `PUBLIC_SITE_DOMAIN` | the website's domain, if it has one |
| `CONSOLE_DOMAIN` | the Superadmin console's domain, if it has one |

Deploy:

```sh
npx wrangler@4 deploy
```

The first deploy builds the image, which takes a few minutes — it also builds
the teachers' and parents' app out of `mobile/`, which is why `wrangler.jsonc`
sits at the repository root.

#### The deploy needs Docker, and says so late

`wrangler deploy` builds the image with the **local Docker CLI** and pushes it
to Cloudflare's registry. Without a Docker daemon it refuses to run at all —
**including with `--dry-run`**, so there is no way to validate the config on a
machine that cannot build the image:

```
✘ [ERROR] The Docker CLI is needed to build the configured image before
  deploying (even in dry-run mode) but could not be launched.
```

That rules out the school's Windows PC, a plain laptop and every cloud shell.
Three ways out, in the order worth trying:

| | |
|---|---|
| **GitHub Actions** | `.github/workflows/deploy-cloud.yml` — Actions tab → *Deploy cloud (Cloudflare)* → Run workflow. The runner has Docker. Needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as repository secrets and nothing installed anywhere. **This is the normal path.** |
| **Docker Desktop locally** | Fine, and what to use when iterating on the Dockerfile itself, because the layer cache is local and the loop is seconds rather than minutes. |
| **A prebuilt registry image** | Replace `images.base.dockerfile` in `wrangler.jsonc` with a registry reference. Only worth it if the image is already being built somewhere for another reason. |

**The service's secrets do not go into GitHub.** `wrangler secret put` talks to
the API and does not build an image, so it runs from any machine, Docker or
not — and the dashboard works too. Keep `DATABASE_URL` and
`LICENCE_SIGNING_KEY` on the Worker alone: a copy in GitHub Actions is a second
place holding the school's database credential and the one key that can mint a
licence for any school for ever, in a system that needs neither to deploy.

### 4.3 DNS

Point a **wildcard** record at the Worker: `*.edusoft.gh`. Then uncomment the
`routes` block in `wrangler.jsonc` and deploy again. Every school enrolled from
then on is reachable at its own address with nothing further to configure.

Until DNS exists the service answers on its `workers.dev` address, which is
enough to enrol a school and point a desktop at.

### 4.4 Check it

```sh
curl -fsS https://<your-address>/health
npx wrangler@4 tail                  # the boot report says what is missing
```

The boot report names every unset variable in plain words. A misconfigured
deployment says so there rather than failing later in front of a school.

---

## 5. Should the database move from Neon to Cloudflare?

**No.** Not a close call, and the reason is not price.

**Cloudflare has no managed Postgres.** Its database is **D1**, which is not
Postgres, caps each database at **10 GB**, and processes queries on one
database **one at a time**. Hyperdrive is not a database either — it is a
connection pooler and query cache in front of a Postgres you already have
somewhere else.

Moving to D1 would mean:

* **Rewriting the cloud half of the platform.** `cloud-python/app/school/*` is
  Postgres: schema-per-school, `search_path`, `FOR UPDATE`, `to_jsonb`
  triggers. D1 has no schemas, so tenant isolation would become a `school_id`
  column on 87 tables — the remembered kind of isolation rather than the
  structural kind, one forgotten `WHERE` clause from showing one school another
  school's pupils.
* **Losing the shared schema.** The cloud's 87 tables are *generated* from the
  desktop's own schema (`scripts/schema-to-postgres.mjs`). That is what keeps
  the two halves the same product and what makes the sync engine's row images
  valid on both sides. A hand-written D1 schema would drift within a release.
* **A latency problem, not a saving.** D1 is reachable from Workers through a
  binding, not from a Python container over TCP. The container would have to go
  through D1's HTTP API — one HTTP round trip per query, for screens that make
  dozens.

There is a version of this that is architecturally sound — one D1 database per
school, 100,000 included, scale-to-zero — but it is a different product written
in JavaScript, not a migration. It is not worth considering until Postgres is
actually the thing that hurts.

**Hyperdrive is worth a look later**, since it is on the free plan and supports
Neon: it pools connections and caches reads at the edge. It helps a Worker more
than a long-lived container with its own pool, so it is not an early win here.

---

## 6. The stack as a whole

| Piece | Now | Verdict |
|---|---|---|
| **Neon** (database) | Free | Keep. Move to **Launch** before the first school — see below. |
| **Cloudflare** (API) | Workers Paid, $5 | Right choice. Expect **$12–15/month** all in for one always-available container. |
| **Vercel** (hosting) | Free | **Probably redundant, and check the licence** — see below. |

### Neon: move off the free plan before the first real school

Not for performance — for the cliffs. The free plan gives **1 GB of storage per
project** and **writes are blocked when it is exceeded**, and **100 compute-hours
per project per month**, after which compute is suspended until the next
billing period. A school's database being read-only in the middle of a fee
collection is not a situation to discover.

**Launch has a $0 base price** and is billed on use: $0.106/CU-hour, $0.35/GB-month
storage, 500 GB egress included. Neon's own worked example for intermittent load
(140 CU-hours, 1 GB) is **$15/month**. For one school it is a few dollars; the
point is the cliffs are gone and the bill grows with the business rather than
stopping it.

One school's data is small — tens of megabytes, not gigabytes — so storage will
not be what costs anything for years. Compute will, and the ten-minute idle
timeout in §3 is what keeps it low.

### Vercel: two things to check

1. **What is it still serving?** The container serves the website, the
   Superadmin console, the school application and the teachers' app, all on one
   origin, because the app finds its API by asking its own origin what it is.
   If Vercel is hosting a separate marketing page, fine — it is one more thing
   to keep in step for no benefit, but harmless. If it is hosting anything the
   product depends on, consolidate onto the container: one address, one deploy,
   one place for a certificate to expire.
2. **The Hobby plan is for non-commercial use.** Read Vercel's current terms
   before a paying school depends on it. This is not a performance question; it
   is the kind of thing that gets noticed at the wrong moment.

### What I would do

* Neon **Launch**, same region, chosen first. ~$5–15/month.
* Cloudflare **Workers Paid** with one container. ~$12–15/month.
* Drop Vercel unless it is serving something the container is not.
* **Total: $20–30/month** for the first several schools, and it grows with
  usage rather than in steps.

The one thing worth paying for sooner than it feels necessary is a **backup you
have restored from**. Neon's history window on Launch is 7 days; a school
losing a term of fees is the end of the relationship, and `host/backup.js`
already exists on the desktop side. Test a restore before the first school, not
after.
