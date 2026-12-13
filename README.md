# Nickland Edusoft v2.0.0
### School Management System for Ghanaian Schools
**Copyright © 2026 Nickland Sales. All rights reserved.**

---

## About
Nickland Edusoft is a professional school management system designed for Ghanaian pre-tertiary schools (Nursery through JHS). Built with Electron + React + SQLite for offline-first operation on Windows PCs.

**Vendor:** Nickland Sales
**Developer:** Nicholas
**Version:** 2.0.0

---

## 🚀 Building the Windows Installer

There are **two ways** to build the `.exe`:

### Option A: Let GitHub build it for you (recommended — no Windows machine needed)

GitHub Actions has a free Windows build server that will compile the `.exe` in the cloud. Push the code to a GitHub repo and the installer is built automatically.

**Step-by-step:**

1. **Create a GitHub account** at https://github.com (free).

2. **Create a new repository.** On GitHub, click the **+** in the top-right → **New repository**. Name it (e.g., `nickland-edusoft`). You can make it **private** if you want — GitHub Actions still works on private repos with 2,000 free minutes/month, which is more than enough.

3. **Upload the code.** The easiest way without Git knowledge:
   - On the new repo page, click **"uploading an existing file"**.
   - Drag and drop the entire contents of this folder (everything except `node_modules/` and `dist-app/` — those are already excluded by `.gitignore`).
   - Add a commit message like "Initial upload" and click **Commit changes**.

4. **Watch the build run.** As soon as you push, GitHub starts building. Click the **Actions** tab in your repo. You'll see a workflow called **Build Windows Installer** running. It takes about 5–10 minutes.

5. **Download the .exe.** When the build finishes (green checkmark):
   - Click on the completed workflow run.
   - Scroll to the bottom — under **Artifacts** you'll see **nickland-edusoft-windows**.
   - Click it to download a ZIP containing the installer (`Nickland-Edusoft-Setup-2.0.0.exe`).

6. **(Optional) Create a tagged release.** If you want a permanent download link instead of an artifact that expires after 30 days:
   - On your repo page, click **Releases** → **Create a new release**.
   - In the **Tag** field, type `v2.0.0` and click **Create new tag: v2.0.0 on publish**.
   - Click **Publish release**.
   - GitHub Actions runs again, and this time it attaches the `.exe` permanently to the release. Anyone can download it from the Releases page forever.

**Building updated versions later:** Just upload your new code to the same repo. The build runs automatically every push. If you change `"version": "2.0.0"` in `package.json` to `"2.0.1"` and tag the release `v2.0.1`, GitHub will publish a versioned release.

### Option B: Build locally on Windows

If you have a Windows PC:

```bash
# 1. Install Node.js 20 from https://nodejs.org
# 2. Install dependencies
npm install

# 3. Rebuild native modules for Electron
npm run rebuild

# 4. Build the installer
npm run build:win

# The .exe appears in dist-app/
```

You'll need Python and Visual Studio Build Tools installed; Node.js usually prompts for these.

---

## The platform: website, school application, Superadmin console

Edusoft is one SaaS platform with three interfaces on one backend and one
database — a public website where a school registers and subscribes, the cloud
application the school then uses, and a Superadmin console where Nickland
manages schools, plans, subscriptions, discounts, exemptions, invoices and
payments.

Each interface has its own domain, named on its own: the schools' domain stays
entirely the schools' (`PORTAL_BASE_DOMAIN`), and the website and the console
get `PUBLIC_SITE_DOMAIN` and `CONSOLE_DOMAIN`. Configure none of them and
everything still works at `/`, `/welcome` and `/console`.

**Every school sets up its own payment provider** — Paystack, Flutterwave,
Hubtel or ExpressPay, whichever it already banks with — plus Arkesel for text
messages to parents, in four steps in its own portal. Fees a school takes go to
that school's own provider account; Nickland never holds them. The same four
adapters run on the offline desktop, so a school keeps its provider whichever
way it works.

**Downloading is opting in.** The desktop installer and the phone app come from
the public website, and the website hands them over only to an account with a
live subscription — a free trial takes payment details and charges GHS 0. The
build is the same file for everybody; what activates a copy is signing in with
the school's own account, which also takes one of the plan's device seats. It is
the arrangement Adobe and Wondershare both settled on, for the reason they did:
a build that has to be kept secret leaks once and is then worthless.

**No subscription, no usage — including offline.** The desktop runs without the
internet, so it carries a short-lived lease signed in the cloud with a key the
school does not have. Stay offline, wind the clock back, copy the folder to
another computer or edit the licence by hand, and it drops to **read-only** —
every record readable, every report printable, nothing deleted, ever, and
everything back the moment the bill is settled.

**Receipts and report cards carry a seal we signed.** A code on the document,
checkable by anybody at `/verify`. Minting one needs a key that lives on the
service and on no school's computer — so a cracked copy runs and simply cannot
produce paperwork that verifies. That, and Electron's ASAR-integrity fuses, are
the two layers that actually hold; everything else raises the cost. Code running
on somebody else's computer can always be changed by somebody determined enough,
and this repository does not pretend otherwise.

**Schools renew themselves.** Reminders go out at 14, 7, 3 and 1 days, on the
day, and once after — in the app, by email and by SMS, each carrying the same
Renew button. Renewal takes mobile money as well as cards.

How that fits together, and how the subscription and billing engine works:
**[`docs/SAAS_PLATFORM.md`](docs/SAAS_PLATFORM.md)**.

## Setting it up

Step by step, from an empty PC to a school running online:
**[`SETUP.md`](SETUP.md)**. Three parts, and they are independent — a school
can run on the first alone, forever, with no internet at all.

**Enrolling schools onto the platform**, using nothing but GitHub and a
browser — no laptop, no terminal, no checkout:
**[`docs/ENROLLING_A_SCHOOL.md`](docs/ENROLLING_A_SCHOOL.md)**. Standing the
platform up is done once; enrolling each school after that is two minutes in
the Superadmin console.

**The first school, online, start to finish** — one school whose desktop is
already running and already holds the data, whose teachers need to work from
their phones: **[`docs/GO_LIVE.md`](docs/GO_LIVE.md)**. The order to do things
in, what each step should say back, and the one step that has a clock on it.

## Quick Start (Development)

```bash
# Install dependencies
npm install

# Rebuild native modules
npm run rebuild

# Run in development mode (hot reload)
npm run dev
```

## The web app (parents, teachers and staff)

The mobile app also builds for the browser, from the same source. Nothing to
install — parents and teachers open an address:

```bash
npm run build:web        # output in mobile/dist-web, plus copies for each server
npm run serve:web        # preview it at http://localhost:4748
```

- **On the school Wi-Fi** the desktop serves it at `http://<desktop-ip>:4747`
  (Settings → Mobile App → Start server). Full features for teachers and
  parents, and it works with the school's internet down.
- **Over the internet** the hosted service serves it on HTTPS, for teachers as
  well as parents — a teacher can mark a register, enter scores and set
  homework **with the school's computer switched off**, and the work reaches
  the school when it next syncs. It can be added to a phone's home screen like
  an installed app.

**On a computer it is shaped like the desktop application.** At 1180 pixels and
up the browser draws the installer's own shell — the crest and sidebar, the
module list with the gold rule on the active one, the search box on Ctrl-K, the
term and the status bar — and the same fourteen modules in the same order: Home, Dashboard,
Students, Academics, Fees Management, Canteen, Transport, Staff Management,
Payroll, Finance, Purchasing & Inventory, Notifications, Messages and Settings.
Each account is shown the ones it holds and is never told the others exist. The
school's own colours, set in Settings → Appearance, apply everywhere at once.
On a phone the app keeps the design it already had, with the same modules under
it.

Teachers get the register, class work and exam marks, the broadsheet and report
cards, lesson notes, homework, the morning **canteen collection**, class
performance and attendance insight, a contact book for their class, and their
own record with a printable profile. Parents get their child's marks against
the grading scale, conduct and remarks, this term's report card and every past
one with the trend across them, the register day by day, the bill line by line
with arrears and payment history, the canteen, homework, timetable, notices and
a message button to the school.

**No money is taken in the app.** A parent sees the balance and every receipt;
settling it opens the school's WhatsApp with the child, class and figures
already written into the message, and the office confirms how to pay. Set the
WhatsApp number and the school crest in Settings → School identity.

The installer packages the web build automatically, so any desktop running the
mobile server is already serving it. Full guide:
**[`docs/WEB_APP.md`](docs/WEB_APP.md)**.

## The office application itself, in a browser

The app above is the **parents' and teachers' app**, built for a phone and made
to fit a laptop. It is not the office application, and the difference matters:
the office application is what admits a pupil, raises a term's bills, runs the
payroll and keeps the books.

That application now runs in a browser too — not a copy of it, and not a
version of it. The same screens, calling the same channels, answered by the
same handlers on the school's own computer. What differs is only how a call
travels:

```
the office PC        window  →  Electron IPC   →  handler
any other machine    browser →  the network    →  the same handler
```

* **On the school Wi-Fi.** Start the server on the office PC
  (Settings → Mobile App), then open `http://<office-pc>:4747/desk` on any
  machine in the building. Nothing to install, and no internet needed.
* **As a desktop client.** The same installer on another office PC, with
  `EDUSOFT_HOST_URL=http://<office-pc>:4747`. It opens no database and starts
  no server — it loads the office application from the host, so a client is
  never a version behind.
* **Hosted.** The same build deployed to the internet against the Python
  service. Not everything works online yet, and the application says which
  parts do rather than failing quietly —
  [`docs/DESK_COVERAGE.md`](docs/DESK_COVERAGE.md) counts it, module by module.

The parents' app at `/` is untouched by any of this: existing links, the APK
and every address a parent already has still answer exactly as before.

```bash
npm run build:desk     # the browser build (the installer packages it)
npm run serve:desk     # look at one before it ships
```

Setting it up in a school: **[`docs/CONNECTING.md`](docs/CONNECTING.md)** —
other computers, phones, and the internet, step by step.
How it works: **[`docs/DESK_APP.md`](docs/DESK_APP.md)**.

## Tech Stack
| Layer | Technology |
|---|---|
| Desktop framework | Electron 32 |
| UI | React 18 + Vite 5 |
| Database | SQLite (better-sqlite3) |
| Auth | bcryptjs (local hash) |
| PDF | Electron printToPDF |
| Excel | ExcelJS |
| Word export | docx + docxtemplater |
| Packaging | electron-builder (NSIS) |
| Mobile + web app | React Native / Expo SDK 51 (`mobile/`) |
| Online school | FastAPI on Render, Postgres on Neon (a schema per school), web app on Vercel |
| CI | GitHub Actions |

## First Run
On first launch the app shows a one-time **Create Super Admin Account** screen. Fill in the admin name, username, and password. After that, the standard login screen appears on every launch. Create accounts for all other staff in **Settings → Users & Access**.

## Project Structure
```
nickland-edusoft/
├── .github/workflows/   # GitHub Actions — Windows build automation
├── electron/            # Electron main process
│   ├── main.js          # App entry point
│   ├── preload.js       # IPC bridge to renderer
│   ├── db/              # SQLite schema + migrations
│   └── ipc/             # Per-module IPC handlers
├── src/renderer/        # React UI (Vite)
│   └── src/
│       ├── pages/       # Top-level pages (Students, Fees, Finance, etc.)
│       ├── components/  # Shared UI components
│       ├── store/       # Zustand global state
│       ├── lib/         # Helpers (formatting, etc.)
│       └── styles/      # Global CSS
├── mobile/              # React Native app — Android, iOS and the web build
├── cloud/               # Thin multi-school portal + sync API (Node, reference)
├── cloud-python/        # The ONLINE SCHOOL — FastAPI, deployed to Render
│   ├── schema/          #   generated from electron/db/database.js — do not edit
│   ├── app/school/      #   the offline modules, ported
│   └── app/school_api.py#   the staff routes, each behind a module permission
├── scripts/             # build-web.mjs, serve-web.mjs
├── resources/           # App icon + initial data files
├── package.json         # Dependencies + electron-builder config
└── vite.config.js       # Vite build config
```

## License
Proprietary software. See LICENSE.txt for full terms.
© 2026 Nickland Sales. Unauthorized copying, distribution, or modification is prohibited.
