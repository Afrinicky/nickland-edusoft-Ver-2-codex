# Going live: one school, teachers online

**Nickland EduSoft · Copyright © 2026 Nickland Sales**

The first online deployment, step by step, for the case it was written for:
**one school whose desktop is already running and already holds the data**,
whose teachers need to work from their phones.

Read [`CLOUDFLARE.md`](CLOUDFLARE.md) for why the hosting is shaped the way it
is, and [`CLOUD_SYNC.md`](CLOUD_SYNC.md) for what the sync engine does. This
document is the order to do things in, and what each step should say back.

Everything here is once. Budget an afternoon, not a day — but **do step 1
first, today**, because it is the one with a clock on it.

---

## What this deploys, and what it leaves out

| | |
|---|---|
| **Deployed** | the school application (every module, on phones and laptops) and its API, on one origin |
| **Not deployed** | the public marketing website, and the Superadmin console |
| **Not in this release** | the parent/student portal — off in `app/release.py`, and not a gap |

The admin and finance modules **are** in the app and cannot be removed from
it, because the gate is the account and not the deployment: the server checks
the module permission on every request, and what an account may not open it is
never shown. A class teacher opens the app on Students, Academics and Canteen
and is not told the rest exists.

The website and the console are left out because this deployment has no use
for them, and the console can suspend a school, grant an exemption and read
the audit trail. `/welcome` and `/console` answer 404 with *"is not part of
this build"*. Everything they were needed for is in step 6.

---

## 1. First: how long has the desktop got?

**Do this before anything else.** An installation works for
**thirty days** from the first time the licensing code ran on its database,
and then goes **read-only** — readable, but no new marks, no new receipts.
Connecting it to a cloud is what clears that, and this whole exercise is what
makes connecting possible. If the clock has already run out, the school is
locked out of its own register right now.

The app says so itself, in Settings → Cloud sync, in these words:

> This copy has not been connected to the school portal yet. Connect it within
> N days — Settings → Cloud sync — or it will become read-only.

If you want the date rather than the countdown, read it from the database. On
the school's PC the file is:

```
%APPDATA%\Nickland Edusoft\nickland-edusoft.db
```

```sql
SELECT key, value FROM settings
 WHERE key IN ('licence_first_run', 'licence_token', 'licence_last_error');
```

`licence_first_run` is a millisecond timestamp; thirty days after it is the
deadline. An empty `licence_token` means it has never held a licence.

**If it is already read-only, this is now urgent rather than merely due, and
nothing below changes — you are doing the thing that fixes it.** Do not
reinstall to reset the clock: a fresh database has none of the school's pupils
in it.

---

## 2. Neon — the region, before anything else

Every screen in this application is many small queries and each one is a round
trip: about 100 ms a screen in-region, over two seconds across a continent.
**For Ghana, pick Frankfurt.** Changing it later means migrating the data.

1. Create the project.
2. Copy the **direct** connection string, the one whose host does **not** contain `-pooler` (in Neon's Connect dialog, switch *Connection pooling* off). The pooled one is PgBouncer in transaction mode, which leaks each school's `search_path` into other statements; the service refuses it at boot. It keeps its own connection pool and does not need Neon's.
3. Make sure it ends `?sslmode=require`. Neon refuses plain connections and
   the error it gives is not obviously about TLS.

There is no schema to load. The service applies its own on first boot, under
an advisory lock, and says which it did in the boot report.

**Watch the free plan's two cliffs:** 1 GB of storage, and 100 compute-hours a
month. Writes are refused past the first; compute is suspended past the
second. A school's database is tens of megabytes, so storage will not be the
problem for years — but pupil photographs are stored in the database as data
URIs at roughly 80 KB each, which is about 70 MB for nine hundred pupils, so
it is not nothing either. See `CLOUDFLARE.md` §6 on moving to Launch.

---

## 3. The licence signing key

```sh
python3 -c "import sys;sys.path.insert(0,'cloud-python');from app.billing.licence import generate_key;print(generate_key())"
```

**The service refuses to start without it**, and it is the thing being
protected: anybody holding it can mint a licence granting any school permanent
full access on any machine for ever, and can forge the seals that make a
school's receipts verifiable. Keep it out of the repository, out of the
database and out of your shell history.

**Changing it later invalidates every licence already issued.** Set it now and
keep it somewhere you will still have in two years.

No terminal to hand? Actions → *Make a licence signing key*
(`.github/workflows/licence-key.yml`) writes one into an artifact. Download
it, paste it into Cloudflare, then delete the artifact.

---

## 4. Secrets, on the Worker

`wrangler secret put` is an API call and builds no image, so it runs from any
machine — Docker or not.

```sh
npx wrangler@4 login
```

```sh
npx wrangler@4 secret put DATABASE_URL
```

```sh
npx wrangler@4 secret put PORTAL_SECRET
```

```sh
npx wrangler@4 secret put LICENCE_SIGNING_KEY
```

`PORTAL_SECRET` is `openssl rand -hex 32`. It signs staff sessions, so
**changing it later signs every teacher out.**

Those three are all that is required. `PLATFORM_ADMIN_KEY` and
`BILLING_CRON_SECRET` are optional and are better left unset for now: without
the first, the `/api/v1/platform/*` routes answer 404, which is one less thing
on the public internet.

Leave `PORTAL_BASE_DOMAIN` unset too. The school then has no address of its
own and everybody gets the school picker — a real state for a one-school
deployment, not an error. Setting it later is safe: a school's id is a slug of
its own name, so it gains an address without anything being rebuilt.

---

## 5. Deploy

Containers need the **Workers Paid** plan. On the free plan the deploy fails at
the container step with a plan error.

`wrangler deploy` builds the image with the **local Docker CLI** and refuses to
run without a daemon — including with `--dry-run`. So unless you have Docker
locally, deploy from a runner:

> **Actions → Deploy cloud (Cloudflare) → Run workflow**

It needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as repository
secrets; `.github/workflows/deploy-cloud.yml` explains where to get both. Tick
`dry_run` first if you want the image built and the config checked without
releasing anything.

The first build takes a few minutes: it also builds the app out of `mobile/`,
which is why `wrangler.jsonc` sits at the repository root.

---

## 6. Check what you deployed

```sh
curl -fsS https://<your-address>/api/v1/health
```

`/health` is deliberately database-independent: it answering tells you the
process is alive and nothing more. `web_app: true` says this build carries the
app rather than the placeholder page.

```sh
curl -fsS https://<your-address>/api/v1/portal/schools
```

**This is the one that proves Neon is reachable.** An empty list is correct
before step 7.

Then the boot report, which is the fastest check that a deploy is what you
meant — it names anything unset, in plain words:

```sh
npx wrangler@4 tail
```

Expect, for this deployment:

```
[edusoft] store: pg
[edusoft] database: ready
[edusoft] subscriptions: ready
[edusoft] platform administration: off (PLATFORM_ADMIN_KEY is not set)
[edusoft] school addresses: none — set PORTAL_BASE_DOMAIN to give schools an address
[edusoft] parents' app: served from this service
[edusoft] offline licensing: on
[edusoft] public website: not in this build
[edusoft] superadmin console: not in this build
```

**`store: pg` and `offline licensing: on` are the two that matter.** `store:
memory` means `DATABASE_URL` did not arrive and every school, account and
receipt will vanish on the next restart. `offline licensing: OFF` means every
installed desktop will run unlicensed.

---

## 7. Enrol the school

A school is **two registers and an identity**, and needs all three:

| | |
|---|---|
| a row in `schools` | what the desktop's sync key is checked against |
| a Postgres **schema** | the tables the hosted application reads |
| a platform **identity** | the administrator email and password an installation activates against |

One command does all three:

```sh
cd cloud-python
DATABASE_URL="postgres://…?sslmode=require" \
  python scripts/enrol_school.py "Ave Maria School" "Kofi Mensah" kofi@school.gh
```

It prints the school id, the **sync key**, and the administrator's username and
**temporary password**. The sync key and the password are shown **once** —
only their hashes are stored. A lost sync key is reissued, never recovered.
**Copy them somewhere before you close the window.**

> `create_school.py` is the older, narrower command: it writes the row and the
> schema and **not** the identity, so a school enrolled with it can sync and can
> never activate an installation. Use `enrol_school.py` unless you specifically
> want the other.

---

## 8. Back up the desktop. Do not skip this

The next step uploads a real school's year of work in one pass. On the school's
PC:

```sh
npm run host:backup
```

Or copy `%APPDATA%\Nickland Edusoft\nickland-edusoft.db` while the app is
closed. **Put the copy on something that is not that computer** — the point of
a backup is surviving the machine.

---

## 9. Connect the desktop

Settings → **Cloud Sync**. Two cards, and both are needed; they do different
things.

**Connection** — this is sync:

| Field | Value |
|---|---|
| Portal URL | the service's address, no trailing slash |
| School ID | the `school_id` from step 7 |
| School API key | the sync key from step 7 |

**Save**, then **Test connection**.

**This computer** — this is the licence:

Enter the administrator **email and password** from step 7. This takes a seat,
and hands back this machine's own device token and a signed licence lease.
**This is what stops the installation going read-only**, and it is a different
credential from the sync key on purpose: the key is the school's and is
shared, the token is this machine's alone and can be revoked without
disturbing anything else.

The installation collects the verifying key from the service by itself
(`/api/v1/licence/key`), so there is nothing to configure for that.

### What happens next, on its own

The first sync notices that this database predates the journal and runs
**adoption**: it writes the school's current contents into the journal as
insert entries, parents before children, and the ordinary upload carries them
up. No bulk-import route and no second way into the cloud's database — the
same engine, the same idempotency ledger, the same conflict rules.

Before it runs, the Status card says:

> This school's existing records go up on the next sync.

It is safe to re-run and it resumes if interrupted, because what it has done
is in the journal rather than in a variable. The seed is not sent — but a class
the school **renamed** is its own fact about its own school, and does travel.

---

## 10. Check the adoption actually landed

Settings → Cloud Sync → **Status**, and watch these go to zero and stay there:

| What it says | What it means |
|---|---|
| **Records waiting to go up** | the journal's backlog. Falls as it uploads |
| **Received, applying** | entries waiting on something they depend on. Normal mid-sync; a number that never moves is not |
| **Could not be applied** | parked. **Investigate before telling the teachers** |
| **Kept this computer's version** | a genuine clash. Every one is recorded on both sides — nothing is overwritten silently |

Then check the two halves agree. Pupils, staff and scores, on the desktop and
against the school's schema in Neon:

```sql
SET search_path TO "<school_id>";
SELECT 'students' AS t, COUNT(*) FROM students
UNION ALL SELECT 'staff', COUNT(*) FROM staff
UNION ALL SELECT 'users', COUNT(*) FROM users
UNION ALL SELECT 'scores', COUNT(*) FROM scores
UNION ALL SELECT 'student_attendance', COUNT(*) FROM student_attendance;
```

Numbers that do not match mean adoption has not finished — sync again and look
at the parked count before going on.

---

## 11. Re-enter the school's settings

**`settings` is not a synced table**, by design — it holds machine-local things
alongside the school's own. So the school's name, its crest, its colours, its
signatures, its vacation and reopening dates and the global score-weight
fallback will all show seed defaults online until somebody enters them.

Settings, in the web app, once. Fifteen minutes.

What **does** travel, and does not need re-entering: `grading_bands` (the
school's own scale), `subjects` with their per-subject `class_weight_pct` and
`exam_weight_pct`, `class_groups`, `terms`, `designations` and
`designation_permissions`.

> Worth checking rather than assuming: if the school set a global
> `class_score_weight_pct` on the desktop, set the same figure online, or the
> same marks will total differently on the two sides for any subject that
> relies on the fallback.

---

## 12. One teacher, then the rest

Have **one** class teacher sign in — with the username and password they
already use on the desktop; `users` and `staff` are synced tables and the
desktop's bcrypt hashes are verified here as-is, so there is nothing to hand
out and no account to create.

Ask them to mark a register and enter a score sheet. Then check both appear on
the desktop after its next sync.

**Then** tell the rest of the staff.

One thing to know before twenty teachers log in at assembly: sign-in is
throttled at 20 attempts a minute per IP address, and everybody on the school's
Wi-Fi shares one. Stagger it, or raise `MAX_PER_WINDOW` in
`app/ratelimit.py` first.

---

## If something goes wrong

| Symptom | Cause | What to do |
|---|---|---|
| Everybody gets the Connect screen | the app could not find its API | On a same-origin deployment this should be impossible. Check `/api/v1/health` answers on the same address the page was served from |
| `store: memory` in the boot report | `DATABASE_URL` did not reach the container | It is a Worker **secret**, not a var. `wrangler secret list` |
| Boot fails, nothing serves | no `LICENCE_SIGNING_KEY` | Step 3. The error names the command |
| `/portal/schools` fails, `/health` fine | Neon unreachable | Pooled string? `?sslmode=require`? Suspended for compute hours? |
| Desktop activates, then goes read-only anyway | it is verifying with the wrong public key — a stale one from another cloud | Clear it and let it refetch: `UPDATE settings SET value='' WHERE key='licence_public_key';` then sync |
| Sync says "Could not be applied" and the number holds | entries whose references will not resolve | `sync_inbox` and `sync_conflicts` in the school's schema. `MAX_ATTEMPTS` is 25, after which an entry stops being retried |
| First screen of the day takes a few seconds | the container had gone to sleep | Expected. Cold start is 1–3 seconds and the idle timeout is ten minutes, which is deliberate: holding it awake keeps Neon's compute awake and spends a month's free allowance in a fortnight |

**Rolling back the service** is redeploying the previous commit — the container
holds no school data at all, and its disk is reset to the image every time it
sleeps. **Rolling back the school's data is step 8 and nothing else**, which is
why step 8 is not optional.
