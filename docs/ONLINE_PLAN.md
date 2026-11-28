# Taking Edusoft online — the plan

**Nickland EduSoft · Copyright © 2026 Nickland Sales**

A plan, not a change. Nothing in this document has been built.

---

## 1. What you have, and the one thing missing

Your school runs Edusoft on the desktop installer. The office PC is the host;
staff reach it from their phones over the school WiFi, other PCs over WiFi and
Ethernet, and the administrator over the LAN from a laptop. It works, and the
people using it are comfortable with it.

One thing is missing: **none of it reaches them at home.**

That is the whole problem. Everything below exists to solve it, and to let
other schools be enrolled on the same system.

---

## 2. The finding that makes this small

The online school application **already exists**.

The staff app has three modes, chosen automatically by asking the address it
is pointed at what kind of service it is (`mobile/src/origin.js`):

| Mode | What it talks to | State |
|---|---|---|
| `host` | the desktop on the school's network | what your school uses today |
| `online` | the school's own real database in the cloud | **already built, already tested** |
| `cloud` | an older, thinner copy of the data | the duplicate to remove |

`online` mode is what you described: same logins, same people, same functions,
one application rather than two. Its API (`cloud-python/app/school_api.py`)
covers every module the app offers — fees, students, academics, staff,
payroll, finance, canteen, transport, inventory, exams, timetable, homework,
attendance, messages, announcements, budgets, books, settings.

**So this is not a build. It is a removal**, plus a small amount of joining up.

---

## 3. What you decided

| | |
|---|---|
| **The online application** | The mobile-style webapp only — one responsive app for phone and PC. The office application stays what it is: the installed program on the school's computer. |
| **On the school's WiFi** | Cloud always. The desktop keeps a synced copy and takes over only when the internet is down. |
| **Billing** | Keep the engine, remove the interfaces. Billing happens in the Superadmin console. |
| **Non-payment** | Enforced, offline included. An unpaid school eventually goes read-only. |

### A note on the billing decision

You chose this over my recommendation to delete the engine, and you were
right. I checked afterwards: **the engine already bills per enrolled student.**
`price_per_student`, `chargeable_students`, `student_amount = chargeable ×
per_student` — exactly the model you described. Deleting it would have meant
rebuilding what is already there and tested.

So billing needs no new engine. It needs the school-facing screens and the
card-payment checkout taken away, and the numbers surfaced in the console:
each school, its student count, what it owes, and a Paid mark you set when the
bank or momo transfer arrives.

---

## 3b. The measurement: what "PC screen = the office application" costs

You asked for one responsive webapp whose PC face is the office application,
and for the size of that to be measured before choosing how. Here it is.

**408 channels in the application. 108 answered in the cloud today. 300 are
not.** Of those 300:

| | | |
|---|---|---|
| **~66** | should never be online | backups of the local file (20), the machine itself (9), the sync settings (9), the LAN mobile server (11), the Excel workbook (8), first-run setup (6), activation (3). The office PC keeps these and should. |
| **~184** | wiring, not new logic | the cloud already implements the module; the channel is simply not exposed. `students` (387 lines), `staff` (475), `fees` (655), `exams`, `finance`, `canteen`, `timetable`, `payroll`, `homework`, plus marks → `academics`, settings and users → `admin`, stock → `stores`, messages → `communications`. |
| **~50** | genuinely missing | documents and report cards (13), receipts (10), the payment desk (10), transport (9 — there is no `transport.py` at all), books (4), photographs (4). |

### The part that costs real money

Report cards, receipts and payslips are **PDFs rendered with headless
Chromium**, and there is no browser in the cloud image. Putting one there
means a much larger image and enough memory to run it — realistically moving
from the 1 GiB instance to 4 GiB, which roughly doubles what the container
costs to keep running.

**Except that the webapp already solved this a different way.** It asks the
server for the document as HTML and prints it with the browser's own print
dialogue. `mobile/src/print.js` is explicit about why:

> The rule: a document printed from a phone or a browser is the document the
> office prints. Not similar — the same.

So the webapp needs no Chromium in the cloud. The office application does.

### What this means for the choice

| | Ship the office UI as the PC face | Give the webapp a PC layout |
|---|---|---|
| API | ~184 channels to wire + ~50 to write | already complete |
| Documents | Chromium in the image, bigger instance | already works, browser prints |
| Codebases | two front-ends, forever | one |
| Front-end work | none | desktop layouts for 26 screens |
| Running cost | roughly double | unchanged |

The office UI is 104 pages against the webapp's 26, so the second column is
not free — wherever the office application goes deeper, those screens have to
be built. But it is front-end work on one codebase, against an API that is
already finished, and it does not change what the hosting costs.

**My recommendation after measuring: give the webapp a PC layout.** It is the
only one of the two that is literally one responsive webapp, and the 300-channel
gap and the Chromium bill both disappear rather than being paid.

---

## 4. What gets removed

Nothing here is used by the school application in `online` mode, the console,
the installer, or the LAN.

| What | Size | Why it goes |
|---|---|---|
| `cloud` mode — `app/staff.py`, the snapshot store, `outbox.js`, `staff_projection.js`, `office_projection.js`, `app/office.py` | ~2,500 lines | A second, thinner copy of the same data, kept in step by a second sync path. `online` mode replaces it entirely. |
| The marketing website — `cloud-python/site/`, `public_api.py` | ~390 lines + 100K | Schools are enrolled by you in the console, not by signing up on a web page. |
| Billing and subscription **interfaces** — the checkout, the school-facing billing screens | part of `billing_api.py` | Schools pay by bank or momo and you record it. The engine underneath stays. |
| The office application online — `desk_api.py`, `cloud-python/desk/` | ~1,030 lines | Decision 1: the office application is the installed program, not a hosted one. |

**Candidate, needs your decision (§7):** `host/server.js` and `host/db/*`
(~104K) — the arrangement that runs the installer's own code on a server. With
the cloud serving schools through Python and the LAN served by the installer,
it has no remaining job.

---

## 5. What gets built

Three small things. Everything else is deletion.

1. **Billing in the console.** A list of schools with student count, amount
   due, and Paid/Unpaid. Reads the existing engine; adds no pricing logic.
2. **Failover in the app.** Today the app picks its mode once, when you
   connect it. For "cloud always, desktop as fallback" it has to notice the
   cloud is unreachable, switch to the school's host, and switch back. This is
   the only real new behaviour in the plan.
3. **Joining up the enrolment path.** The school is created in the console,
   the installer is pointed at it, and the school's existing records are
   carried up. The parts of this are built and tested; they need connecting to
   the console as one action.

---

## 6. The risks, plainly

Five, and the first three all come from "cloud always" rather than "LAN
first". That was your call and it is a defensible one — a single live system
is easier to reason about than two — but these are its costs.

**The fallback must be current.** The desktop can only take over if its copy is
up to date, which means it has to be running and syncing most of the time. If
the office PC is switched off for a week and the internet fails on Friday, the
fallback is a week old. The app should say how stale it is rather than pretend.

**Switching is new behaviour.** Detecting an unreachable cloud, failing over to
the LAN, and coming back is logic the app does not have. It is the piece most
likely to misbehave in the field, because it only runs on a bad day. It is
also a change to the mobile app, which you have asked me to be careful with.

**The school's internet becomes load-bearing.** Today the LAN works with no
internet at all. After this, the normal path needs it; the fallback covers an
outage, but a slow connection is slow for everyone all day.

**Latency.** From Ghana to a European region is roughly 150–250 ms per request,
and a screen makes several. Noticeably slower than the LAN, and fine — but it
should be measured on the real deployment rather than assumed.

**Enforcement cuts both ways.** Keeping offline licensing means a signing key
that must never be lost or changed: change it and every installed desktop drops
to read-only until it collects a fresh licence.

---

## 7. What I need from you before starting

1. **`host/server.js` — remove or keep?** (§4). It is the last of the duplicate
   hosting paths. I do not want to remove it on my own judgement.
2. **The first school's cutover.** Your own school is live on the installer
   today. The safe order is: enrol it in the console, let its records sync up,
   check them against the desktop, and only then point staff at the cloud. Is
   there a date, or a quiet week, that should drive this?
3. **Addresses.** Each school at its own `name.yourdomain` (needs a wildcard
   DNS record), or one address with a school picker?

---

## 8. The order I would work in

Each step leaves the system working. Nothing starts until you say go.

1. Remove `cloud` mode and the marketing site. Pure deletion; the application
   is untouched because it already prefers `online`.
2. Remove the office application from the cloud and the billing interfaces.
3. Billing in the console.
4. Failover in the app — the one piece with real risk, done on its own so it
   can be tested on its own.
5. Enrol your school, sync its records up, verify against the desktop.
6. Cut staff over to the cloud address.

Steps 1 and 2 are deletion and can be done quickly. Step 4 is the one worth
taking slowly.
