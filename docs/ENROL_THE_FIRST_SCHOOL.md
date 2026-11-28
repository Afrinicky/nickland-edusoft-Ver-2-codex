# Enrolling the first school

**Nickland EduSoft · Copyright © 2026 Nickland Sales**

Step by step, for the case that is actually in front of you: **a school that is
already running the offline installer and whose data has to come up into the
cloud.** A school starting fresh is the easier path and is noted where it
differs.

Deployment and hosting are in [CLOUDFLARE.md](CLOUDFLARE.md). This document
starts once the service answers `/health`.

The path is rehearsed end to end by two suites: `cloud-python/tests/test_sync.py`
(62 assertions, against a real Postgres school) and `test/sync_engine.js`
(72 assertions, two databases and the engine between them, including the
adoption of a school that has been offline for months).

---

## Before you start

| | |
|---|---|
| The service answers | `curl -fsS https://<address>/health` |
| `PLATFORM_ADMIN_KEY` is set, 24+ characters | without it **enrolment answers 404** |
| `PORTAL_BASE_DOMAIN` is set | without it **the school has no address of its own** — set it now, not after |
| `LICENCE_SIGNING_KEY` is set and kept | changing it later invalidates every licence already issued |
| Neon is in the right region | chosen first; see CLOUDFLARE.md §4.1 |
| **The school's existing database is backed up** | copy `nickland-edusoft.db` off that computer before you touch it |

That last one is not a formality. Everything below is designed to be safe and
is tested, and it is still the only copy of a school's year of work.

---

## Step 1 — Enrol the school

Console → **Enrol a school**. Fill in the school's name and the
administrator's name, email and a password of at least eight characters.

One act creates all of it: the Postgres schema (87 tables, seeded), the
registry row, the administrator inside the school's own schema, their platform
identity, the subscription, and a **sync key shown once**.

Write down, before you leave the page:

* the school's address — `<school-id>.edusoft.gh`
* the `school_id`
* the administrator's email and the password you chose
* the sync key (it is stored as a hash; it cannot be read back, only reissued)

> **Use a NEW administrator account, not one the school already uses.**
>
> The school's own staff accounts are coming up from its desktop in step 4,
> with the usernames the staff already know. If you enrol with a username that
> already exists on that desktop, the two collide: the cloud records a conflict
> rather than merging them, and somebody has to sort it out by hand. Enrol as
> something like `nickland-setup`, and the school signs in with its familiar
> accounts once step 4 has finished.

The administrator **will be made to change that password at first sign-in**.
That is deliberate: a password you chose has been read by somebody at Nickland,
written in a handover note and probably sent over WhatsApp.

---

## Step 2 — Check the school exists and works

Open the school's address in a browser and sign in as the administrator. You
should see classes, subjects and terms already there, and an empty pupil roll.

If that works, the cloud half is correct and anything that goes wrong later is
on the desktop side.

**A school starting fresh stops here.** It can work entirely through the
browser and the phone app from this moment: Settings → Users & Access is where
the administrator adds their staff. Install the desktop whenever they want it.

---

## Step 3 — Upgrade the school's computer

Install this release on the computer that holds the school's data.

On first launch it migrates the database: it adds a stable identity to every
record that crosses between machines, installs the journal that records
changes, and gives the rows every school starts with — the designations, the
classes, the subjects — the identity they have in the cloud as well.

That last part is what stops the school opening its class list to find Primary
1 twice. It happens once and never again: after the first sync, a record's
identity is fixed.

Nothing else about the application changes. The LAN host still serves the
school's own network on **port 4747**, the phone app still works, and nobody
has to sign in differently.

---

## Step 4 — Connect the computer to the school's cloud

In the application: **Settings → Cloud → This computer**.

Enter the administrator's email and password from step 1, the portal URL, and a
name for the machine (`Office PC`). Press **Connect this computer**.

That exchanges the password for **this machine's own credential** — not the
school's shared key — plus the school id and a signed licence. The device
credential is what lets the cloud tell one of the school's computers from
another, which is how a second computer later learns about the first one's
morning without being handed back its own work.

The screen then shows the school id and `Connected: not yet`.

---

## Step 5 — The school's existing records go up

Nothing to press. On the next sync — within a few minutes, or press **Push
now** — the desktop notices that it has a history and no journal entries about
it, and writes its current contents into the journal as a one-time pass.
The ordinary upload then carries them.

Watch **Settings → Cloud → Status**:

```
Records waiting to go up:  2,431      →   0
```

For a school with a year of work this takes a few minutes on a reasonable
connection, and it is **resumable**: if the connection drops, nothing is lost
and the next sync carries on from exactly where it stopped. Nothing is sent
twice, and no payment can be recorded twice, whatever is replayed.

It does not re-send the designations, classes and subjects every database
already has — but it *does* send any the school renamed, because the school's
name for its own class is a fact about that school.

### Then check the two sides agree

In the cloud, signed in as the administrator: the pupil roll, the staff list,
and this term's fees. Compare against the desktop. They should match.

```sh
curl -fsS -H "x-school-key: <sync key>" https://<address>/api/v1/sync/journal/status
```

That reports what the cloud holds, what is waiting to apply, what is **parked**
(could not be applied, with the reason written down) and how many **conflicts**
are outstanding. `parked: 0` and a roll that matches is the signal that the
school is fully up.

---

## Step 6 — The school is live

From here the same accounts, roles and permissions work from:

* the **web** — the office application in a browser, at the school's address
* the **phone app** — teachers and staff
* the **desktop** — as before
* the **school's own network** — the LAN host on port 4747, unchanged

Work done in any of them reaches the others on the next sync. Work done with no
internet at all keeps working and goes up when the connection returns.

### What happens when two people change the same thing

Decided per module, deliberately, and never by silently overwriting:

| | |
|---|---|
| **Money** — payments, receipts, bills | The cloud holds the ledger. A payment is a row that either exists or does not, never a field to reconcile. |
| **A teacher's own work** — registers, marks, homework | Settled where it was entered. A register marked in a classroom at 8am offline is not a stale copy of anything. |
| **Everything else** | The cloud wins a genuine clash. |

Whichever value loses is written to the conflict list, visible on
**Settings → Cloud**, with who entered it and from which machine. Nothing is
dropped quietly.

### Receipt numbers across two machines

The desktop is granted a **block** of receipt numbers from the school's own
counter — 500 at a time, topped up before it runs out — so the office PC and
the cloud can never both issue receipt 101. If a machine runs out of its block
while offline it issues visibly different numbers (`4500-A7F3`) rather than
refusing the payment, which is the signal to reconnect.

---

## Still outstanding

Two things, named rather than buried.

* **The Windows installer has not been built or verified.** It cannot be built
  in a Linux container. `win.target` is `nsis-web` and CI publishes the
  `.nsis.7z` the stub downloads, but `nsisWeb.appPackageUrl` in `package.json`
  is still a placeholder and must point at wherever that package is hosted.
  **Build it and install it once before giving it to a school.**
* **The website's `/register` page.** It still exists and its form will be
  refused by the API with a message saying Nickland sets schools up. Worth
  deciding on before launch — a visitor filling in a form that cannot succeed
  is a poor first impression, and the honest fix is website copy rather than
  code.

Also switched off for this release: **the parent/student portal.** Parents
cannot sign in and the parent routes refuse. The `parents` table keeps every
row and Settings → Mobile App still provisions accounts, so nothing is lost and
one flag brings it back.

---

## If something goes wrong

| Symptom | Cause |
|---|---|
| Enrolment answers 404 | `PLATFORM_ADMIN_KEY` unset or under 24 characters |
| The school has no address | `PORTAL_BASE_DOMAIN` unset — CLOUDFLARE.md §4.2 |
| "Schools are set up by Nickland" on the website | Working as intended |
| The desktop offers to create a school | `EDUSOFT_ALLOW_LOCAL_SETUP` is set; unset it |
| A desktop will not connect | Check the seat count on the subscription; the error names the machines using them |
| The administrator cannot sign in | They must change the password first; that is the forced change, not a failure |
| "Records waiting to go up" is not falling | Check `blocked` on Settings → Cloud. `insecure_url` means the address is `http://` — the device credential travels over this link |
| `parked` is above zero | Entries that could not be applied. Each has its reason in `sync_conflicts` on the receiving side; the commonest is a record referencing something that was deleted |
| The class list has duplicates | A class was renamed on the desktop before the first sync. The cloud's seeded original is the unused one; delete it there |
