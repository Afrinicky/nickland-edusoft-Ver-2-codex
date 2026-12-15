# Nickland Edusoft Cloud — production image.
#
# ONE deployment is the whole product: the parents' and teachers' app, the
# parent portal API, the staff API, and the online school's own office
# application, all on one origin. That matters beyond tidiness — the app finds
# its API by asking its own origin what it is (mobile/src/origin.js), so an
# image that carries the app has nothing to configure and nothing to get
# wrong, and a school's address (ave-maria-school.edusoft.gh) is a complete
# product rather than an API endpoint.
#
# It used to carry the API alone, while `app/webapp.py` said the Dockerfile
# filled `webapp/` — it never did, the directory is gitignored, and every
# deployment answered `/` with the placeholder page. Now the app is built here.
#
# The build context is the REPOSITORY ROOT, not cloud-python/, because the app
# being built lives in mobile/:
#
#   docker build -f cloud-python/Dockerfile -t edusoft-cloud .
#
# The Render blueprint says the same thing with dockerContext.

# ── The app ────────────────────────────────────────────────────────────────
FROM node:22-slim AS webapp

WORKDIR /build
COPY mobile/package.json mobile/package-lock.json ./mobile/
RUN npm ci --no-audit --no-fund --prefix mobile

COPY mobile ./mobile
COPY scripts/build-web.mjs ./scripts/build-web.mjs

# --only-build: produce mobile/dist-web and do not try to copy it into server
# directories that are not in this stage. No EXPO_PUBLIC_PORTAL_URL is baked
# in, deliberately — the API is this same origin, and an address compiled into
# the bundle is an address that can be wrong.
RUN node scripts/build-web.mjs --only-build

# ── The service ────────────────────────────────────────────────────────────
FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PORT=8080

WORKDIR /app

# Install deps first for better layer caching.
COPY cloud-python/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# App code.
COPY cloud-python/app ./app
COPY cloud-python/scripts ./scripts

# The public website and the Superadmin console — plain HTML, CSS and JS, with
# no build step, served by app/site.py. Hostname decides which one a request
# gets; see that module.
COPY cloud-python/site ./site
COPY cloud-python/console ./console

# ── Which surfaces this image actually carries ─────────────────────────────
#
# `app` (the default) carries the school application and the API, and NOT the
# public website or the Superadmin console. `all` carries everything.
#
# The default is the narrow one because the first deployment of this product is
# a school whose teachers need to work online, and nothing else: a marketing
# page and the console that can suspend a school, grant an exemption or read
# the audit trail are surfaces that deployment has no use for, and an unused
# surface on the public internet is only ever a liability.
#
# Nothing is lost by leaving them out:
#
#   enrolling a school   scripts/create_school.py does both halves of it and
#                        prints the sync key; the console is a second way in,
#                        not the only one
#   the school's accounts come up from the desktop — `users` and `staff` are
#                        synced tables and the desktop's bcrypt hashes verify
#                        here as-is, so no account has to be made online
#
# app/site.py already treats a missing interface as a legitimate state rather
# than an error: `available()` tests for its index.html, `/welcome` and
# `/console` answer 404 with "is not part of this build", and the boot report
# says "not in this build" in those words. This switch chooses between two
# states the service already knows how to be in.
#
# Copied and then removed, rather than conditionally copied, because COPY
# cannot be conditional. The cost is one layer; the alternative is two
# Dockerfiles that drift.
#
#   docker build --build-arg SURFACES=all -f cloud-python/Dockerfile .
#
# Cloudflare builds this image from wrangler.jsonc, which passes no build
# argument — so a Cloudflare deployment gets the default, which is the one it
# wants. To put them back there, change the default below and deploy.
ARG SURFACES=app
RUN if [ "$SURFACES" = "app" ]; then rm -rf ./site ./console; \
    elif [ "$SURFACES" != "all" ]; then \
      echo "SURFACES must be 'app' or 'all', not '$SURFACES'" >&2; exit 1; \
    fi

# The platform's own tables, applied on first boot. Two files: the sync and
# registry tables, and the subscription/billing tables beside them. A service
# that shipped only the first would start, serve, and fail at the first
# checkout — so both are copied here rather than one being remembered.
COPY cloud-python/schema.sql ./schema.sql
COPY cloud-python/schema-saas.sql ./schema-saas.sql
COPY cloud-python/boot.py ./boot.py

# A SCHOOL's tables, and the designations, classes, grading bands and settings
# every school opens with — read by app/school/db.py when a school is enrolled.
# Left out of the image once, which cost nothing until the first school was
# enrolled on a real deployment and enrolment answered "The school's database
# could not be created: no such file or directory".
COPY cloud-python/schema ./schema

# The built app, where app/webapp.py looks for it.
COPY --from=webapp /build/mobile/dist-web ./webapp

# Run as a non-root user.
RUN useradd -m appuser
USER appuser

EXPOSE 8080

# Honor the platform-provided $PORT (Render/Fly/Cloud Run set it).
# boot.py runs uvicorn and, if it dies on the way up, answers for a minute
# with the reason, so the Worker can show it instead of "exit code 1".
CMD ["python", "boot.py"]
