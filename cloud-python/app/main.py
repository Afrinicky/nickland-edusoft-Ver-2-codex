"""Nickland Edusoft Cloud — FastAPI portal + sync service (Python).

Same HTTP contract as the original Node service, so the (JS) desktop sync
client and the parent web app work against it unchanged. Two auth schemes:
  • x-school-key  → /api/v1/sync/*  and  /api/v1/admin/*   (desktop + portal backend)
  • Bearer token  → /api/v1/portal/* (schools + login public; rest need the token)
The cloud holds only the thin read model + change queue; the desktop stays the
source of truth.
"""
import datetime
import os
from fastapi import FastAPI, Request, Header, HTTPException
from fastapi.responses import JSONResponse, HTMLResponse, FileResponse
from fastapi.middleware.cors import CORSMiddleware

from . import admin_api
from . import billing
from . import billing_api
from . import integrations_api
from . import office
from . import payments as cloud_payments
from . import parent_api
from . import school_api
from . import desk_api
from . import portal_auth as pauth
from . import portals as portal_model
from . import platform_api
from . import public_api
from . import release
from . import ratelimit
from . import site as site_files
from . import staff as staff_api
from . import webapp
from .store import create_store

_SITE_PATH = os.path.join(os.path.dirname(__file__), "..", "public", "index.html")
try:
    with open(_SITE_PATH, encoding="utf-8") as fh:
        SITE = fh.read()
except OSError:
    SITE = "<!doctype html><title>Nickland Edusoft</title><p>Portal site not found.</p>"


_reported = False


def boot_report(store):
    """What this service is, in the log, at the moment it starts.

    Once per process. A worker's configuration is a property of the worker, not
    of each app object built inside it — and the test suites build several.

    Every line here is something that has been got wrong on a deploy and found
    out later by the wrong person: the database not migrated (a parent gets a
    500), no operator key (enrolment answers 404), an operator key a few
    characters short (enrolment answers 404 and the operator concludes the
    variable did not apply), no base domain (schools have no address), no web
    app in the image (the portal serves a placeholder page). None of it is
    secret — the values are never printed, only whether they are there.
    """
    global _reported
    if _reported:
        return
    _reported = True

    lines = [f"store: {store.kind}"]

    if store.kind == "pg":
        try:
            if store.platform_tables_ready():
                lines.append("database: ready")
            else:
                store.apply_schema()
                lines.append("database: the platform tables were missing and have been created")
        except Exception as err:
            # Not fatal. A database that is briefly unreachable must not stop
            # the service from booting — it opens connections on first use, and
            # the tables are created then instead.
            lines.append(f"database: not reachable at boot ({err.__class__.__name__}); "
                         "will be set up on the first request that needs it")

    seeded = getattr(store, "_billing_seeded", None)
    if seeded is None:
        lines.append("subscriptions: NOT READY — the billing tables could not be "
                     "prepared; schools are not billed and keep full access")
    elif any(seeded.values()):
        lines.append("subscriptions: ready (seeded "
                     + ", ".join(f"{n} {k.replace('_', ' ')}"
                                 for k, n in seeded.items() if n) + ")")
    else:
        lines.append("subscriptions: ready")

    from .billing import provider as billing_provider

    def _billing_repo(store):
        """The repo, or None when the billing tables cannot be reached. The
        boot report must survive a database that is briefly down."""
        try:
            from .billing.repo import repo_for
            return repo_for(store)
        except Exception:
            return None

    lines.append("subscription payments: " + (
        "on" if billing_provider.configured(_billing_repo(store)) else
        f"off (no gateway configured) — schools can register and start a trial, "
        f"but no card is taken. Set one in the console, or {billing_provider.ENV_SECRET}."))

    key = os.environ.get(platform_api.ENV_KEY, "")
    if platform_api.platform_enabled():
        lines.append("platform administration: on")
    elif key:
        lines.append(f"platform administration: OFF — {platform_api.ENV_KEY} is only "
                     f"{len(key)} characters and at least {platform_api.MIN_KEY_LENGTH} "
                     "are required, so no school can be enrolled over the API")
    else:
        lines.append(f"platform administration: off ({platform_api.ENV_KEY} is not set)")

    domains = platform_api.portal_base_domains()
    # The portal domain is the schools', whole and undivided: its bare name and
    # every subdomain of it reach the school application. The website and the
    # console are named separately below and take nothing from it.
    lines.append("school addresses: " + (
        f"*.{domains[0]}" + (f" (also {', '.join(domains[1:])})" if len(domains) > 1 else "")
        if domains else "none — set PORTAL_BASE_DOMAIN to give schools an address"))

    lines.append("parents' app: " + ("served from this service" if webapp.is_available()
                                     else "not in this build — / serves the placeholder page"))

    # Offline licensing. Said out loud on every boot, because a platform that
    # is quietly not signing licences is a platform whose desktops all run
    # unlicensed and nobody notices until they look at the revenue.
    from .billing import licence as licence_lib
    if licence_lib.managed():
        keys = len(licence_lib.public_keys())
        lines.append("offline licensing: on"
                     + (" (a key rotation is in flight — two keys verify)"
                        if keys > 1 else ""))
    else:
        lines.append("offline licensing: OFF — every installed desktop will run "
                     f"unlicensed. {licence_lib.ENV_ALLOW_WEAK} is set; unset it "
                     f"and set {licence_lib.ENV_KEY}.")

    # The other two interfaces, and where each one actually answers. Said as
    # three separate lines because they are three separate decisions, and the
    # commonest deployment mistake is assuming one of them follows from another.
    for label, kind, env, prefix in (
            ("public website", "site", site_files.ENV_SITE_DOMAIN, site_files.SITE_PREFIX),
            ("superadmin console", "console", site_files.ENV_CONSOLE_DOMAIN,
             site_files.CONSOLE_PREFIX)):
        where = site_files.domains(env)
        if not site_files.available(kind):
            lines.append(f"{label}: not in this build")
        elif where:
            lines.append(f"{label}: {', '.join(where)} (also {prefix})")
        else:
            lines.append(f"{label}: {prefix} — set {env} to give it a domain")

    # A school's own tables are read from files when it is enrolled. They were
    # once left out of the image, which nothing noticed until the first school
    # was enrolled on a real deployment — by which point somebody is on the
    # phone. Checked here instead, where it costs a stat call at boot.
    try:
        from .school import db as school_db
        missing = [f for f in ("school.sql", "seed.sql")
                   if not os.path.isfile(os.path.join(school_db._SCHEMA_DIR, f))]
        if missing:
            lines.append("school template: MISSING (" + ", ".join(missing) + ") — "
                         "no school can be enrolled until this build carries it")
    except Exception as err:
        lines.append(f"school template: could not be checked ({err.__class__.__name__})")

    print("\n".join("[edusoft] " + l for l in lines), flush=True)


def create_app(store=None) -> FastAPI:
    # BEFORE anything else, and deliberately fatal. The signing key is the whole
    # of the offline protection: anybody holding it can mint a licence granting
    # any school permanent full access on any machine for ever. A service that
    # starts without one serves every desktop unlicensed and looks perfectly
    # healthy doing it, which is the worst kind of failure there is — so it is
    # refused here, beside DATABASE_URL and PORTAL_SECRET, rather than
    # discovered in a revenue report six months later.
    from .billing import licence as licence_lib
    licence_lib.require_key()

    app = FastAPI(title="Nickland Edusoft Cloud", docs_url=None, redoc_url=None)
    # Wildcard origins are correct here and not the hole they look like: every
    # authenticated call carries a Bearer token, nothing is authorised by a
    # cookie, and Starlette refuses `allow_credentials` alongside a wildcard.
    # A page on another origin can therefore make a request and cannot make an
    # AUTHENTICATED one without already holding the token. The separately
    # hosted deployment in DEPLOY.md §3 needs this.
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"],
                       allow_headers=["*"])

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        """The headers a browser needs in order to protect the person using it.

        They were set on two hand-written responses and nowhere else, which
        meant the console — the one interface that can suspend a school, grant
        an exemption or read the audit trail — could be framed by any page on
        the internet. A superadmin clicking what they think is a cookie banner
        while their session is live is the whole of a clickjacking attack.

          X-Frame-Options / frame-ancestors  no framing, by anybody
          X-Content-Type-Options             no MIME sniffing
          Referrer-Policy                    a school's own address is not
                                             leaked to whatever it links to
          HSTS                               only over TLS, and never on a bare
                                             hostname, which would pin a
                                             developer's localhost to https
        """
        response = await call_next(request)
        headers = response.headers
        headers.setdefault("X-Content-Type-Options", "nosniff")
        headers.setdefault("X-Frame-Options", "DENY")
        headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        headers.setdefault("Permissions-Policy",
                           "geolocation=(), microphone=(), camera=(), payment=()")
        # `frame-ancestors` is the modern half of X-Frame-Options and the only
        # one some browsers still honour. Deliberately not a full CSP: the
        # school application is an Expo bundle that would need a long
        # script-src, and a CSP written wrongly breaks the product silently.
        headers.setdefault("Content-Security-Policy", "frame-ancestors 'none'")
        if request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https":
            headers.setdefault("Strict-Transport-Security",
                               "max-age=31536000; includeSubDomains")
        return response
    app.state.store = store or create_store()

    # The subscription engine's own defaults: the plans, the features, the grid
    # between them and the platform's settings. Done HERE rather than in
    # `boot_report`, which runs once per process and can be switched off — a
    # platform with no plans cannot sell anything, and the second service built
    # in a test process needs its own seeded store as much as the first does.
    app.state.store._billing_seeded = billing.bootstrap(app.state.store)

    # Every API router, mounted BEFORE the catch-all that serves static files,
    # so none of them can be shadowed by it.
    #
    # Order matters once more, between two of these: `/api/v1/school/billing`
    # has to be matched before `/api/v1/school`'s own routes. A school's billing
    # section is deliberately NOT gated on its subscription — a suspended school
    # must be able to reach the page that says so and the button that fixes it —
    # and that is exactly why it is a separate router rather than more handlers
    # in school_api.
    app.include_router(public_api.router)
    app.include_router(admin_api.router)
    app.include_router(billing_api.router)
    app.include_router(integrations_api.router)
    # The online school itself: every module the offline system has, against
    # that school's own Postgres schema.
    app.include_router(school_api.router)
    # The office application's own contract — the same browser build a school's
    # computer serves at /desk, pointed here instead. See app/desk_api.py.
    app.include_router(desk_api.router)
    # The parent/student portal is off for this release — see app/release.py
    # for why it is a flag and not a deletion. The webhook router stays
    # mounted either way: it carries the payment-gateway callback, which is how
    # money a school has already taken gets confirmed, and dropping it would
    # lose settlements rather than hide a surface.
    if release.parent_portal_enabled():
        app.include_router(parent_api.router)
    app.include_router(parent_api.webhook_router)

    if os.environ.get("EDUSOFT_QUIET_BOOT") != "1":
        boot_report(app.state.store)

    # Optional seed for dev / cross-language testing: provision a known school.
    seed_id, seed_key = os.environ.get("SEED_SCHOOL_ID"), os.environ.get("SEED_SCHOOL_KEY")
    if seed_id and seed_key and hasattr(app.state.store, "add_school"):
        app.state.store.add_school(seed_id, os.environ.get("SEED_SCHOOL_NAME", seed_id), seed_key)

    def S():
        return app.state.store

    def require_school(x_school_key, request=None):
        """The school behind a credential — either the school's own sync key,
        or one activated device's own token.

        Both, because activation (see /api/v1/activate) gives each machine its
        own credential rather than handing out the shared key. A device token
        that has been deactivated resolves to nothing, so pressing Deactivate
        cuts that machine off at its very next request.
        """
        school = S().get_school_by_key(x_school_key) if x_school_key else None
        if not school and x_school_key:
            from .billing.devices import by_token
            from .billing.repo import repo_for
            try:
                device = by_token(repo_for(S()), x_school_key)
            except Exception:
                device = None
            if device:
                school = S().get_school(device["school_id"])
                if school:
                    school = {**school, "device_id": device["device_id"],
                              "device_row": device["id"]}
        if not school:
            # A key that belongs to no school. Written to the PLATFORM's log and
            # never to a school's: the school an attacker was aiming at must not
            # end up holding the record of the attempt, or the victim's audit
            # trail becomes the attacker's diary. The key itself is not recorded
            # — a log that held credentials would be a second place to steal
            # them from — only that one was presented and refused.
            platform_api.audit(
                S(), "key_refused", actor="anonymous", outcome="refused",
                detail=("A school key was presented that belongs to no school."
                        if x_school_key else "A school-key route was called with no key."),
                remote_addr=_client_addr(request))
            raise HTTPException(status_code=401, detail={"ok": False, "error": "invalid school key"})
        return school

    def require_parent(authorization):
        token = authorization[7:] if authorization and authorization.startswith("Bearer ") else None
        claims = pauth.verify_token(token) if token else None
        # A staff token must never open a parent endpoint. Without the explicit
        # check it would fall through to a lookup for a missing parent_id,
        # which is the kind of thing that matches one day by accident.
        if not claims or claims.get("role") == "staff" or not claims.get("parent_id"):
            raise HTTPException(status_code=401, detail={"ok": False, "error": "Please sign in."})
        rec = next((s["payload"] for s in S().list_snapshots(claims["school_id"], "parent_auth")
                    if s["payload"] and s["payload"].get("parent_id") == claims["parent_id"]), None)
        if not rec or not rec.get("is_active"):
            raise HTTPException(status_code=401, detail={"ok": False, "error": "Account unavailable."})
        return claims, rec

    # ── Website ──
    # The legacy hand-written parent page, kept reachable by name so a school
    # can be pointed back at it if the new app misbehaves.
    @app.get("/legacy", response_class=HTMLResponse)
    def legacy_site():
        return HTMLResponse(SITE)

    def _interface(request):
        """Which of the platform's three faces this request is for.

        The hostname decides — www and the bare domain get the website, `admin.`
        gets the console, everything else gets the school application. A
        deployment that has configured no domain is unchanged: every address
        gets the application, exactly as before, and the website and console are
        reached at /welcome and /console instead.
        """
        try:
            host = request.headers.get("x-forwarded-host") or request.headers.get("host")
        except Exception:
            return None
        return site_files.interface_for(host)

    def _serve(kind, url_path="/"):
        """One of the hand-written interfaces, or None when it is not built."""
        found = site_files.resolve(kind, url_path)
        if not found and not os.path.splitext(url_path)[1]:
            found = site_files.shell(kind)          # a client-side route
        if not found:
            return None
        return FileResponse(found, media_type=site_files.content_type(found), headers={
            "Cache-Control": site_files.cache_header(url_path),
            "X-Content-Type-Options": "nosniff",
        })

    @app.get("/", response_class=HTMLResponse)
    @app.get("/portal", response_class=HTMLResponse)
    @app.get("/app", response_class=HTMLResponse)
    def site(request: Request):
        wanted = _interface(request) if request.url.path == "/" else None
        if wanted:
            served = _serve(wanted, "/")
            if served:
                return served
        shell = webapp.shell()
        if shell:
            return FileResponse(shell, media_type="text/html; charset=utf-8",
                                headers={"Cache-Control": "no-cache"})
        return HTMLResponse(SITE)

    @app.get("/health")
    @app.get("/api/v1/health")
    def health():
        return {"ok": True, "store": S().kind, "web_app": webapp.is_available()}

    # ── The address a school was given ──
    # `ave-maria-school.edusoft.gh` is not a lookup table and not a redirect:
    # the id is a slug of the school's own name, so the host IS the answer, and
    # a school enrolled a second ago is reachable without anything being
    # configured for it. What that address has to do is narrow the two public
    # discovery routes to the one school it names, because the app adopts a
    # single school without asking (mobile/src/auth.jsx) and offers a picker
    # for several. Answering a school's own address with every school on the
    # platform is how a parent ends up picking somebody else's.
    #
    # Narrowing only. The host says which school is being ASKED for; every
    # existing check on whether that school exists and who may read it is
    # untouched, and a request arriving on the bare domain, on an unconfigured
    # deployment, or on a host under no configured domain still sees the list
    # it always saw.
    def _host_school(request):
        """The school this request's address names, or None.

        The forwarded header first: TLS is terminated at the platform's edge,
        so `Host` by then is the internal one. It is a header a caller can set
        themselves, which is why it can only ever narrow what is already
        public — the tenant list — and authorises nothing.
        """
        if request is None:
            return None
        try:
            host = request.headers.get("x-forwarded-host") or request.headers.get("host")
        except Exception:
            return None
        return platform_api.school_id_from_host(host)

    def _only(schools, sid):
        """The named school alone, or every school when the name is not one.

        An address under the platform's domain that belongs to no school is
        answered with nothing rather than with everything: it is a school that
        has not been enrolled yet, or a typo, and either way the app saying
        "no schools are available at that address yet" is the truth, where a
        picker listing every other school in the country is not.
        """
        if not sid:
            return schools
        return [s for s in schools if str(s.get("school_id")) == sid]

    # ── Public portal ──
    # The same path a desktop host answers, so a client can ask one question —
    # "what are you?" — instead of probing endpoint by endpoint. A host returns
    # a `school`; this returns the tenant list.
    @app.get("/api/v1/info")
    def info(request: Request):
        """One question — "what are you?" — so a client never has to be told.

        `online` says this service holds whole schools in Postgres, not only
        the thin read model, and therefore that the finance, administration and
        system portals can be reached from here.
        """
        online, schools = False, []
        try:
            from .school import db as school_db
            schools = school_db.provisioned()
            online = bool(schools)
        except Exception:
            online, schools = False, []
        sid = _host_school(request)
        out = {"ok": True, "mode": "online" if online else "cloud",
               "portal": True, "staff": True, "online": online,
               "schools": _only(schools or S().list_schools(), sid)}
        if sid:
            # Said plainly as well as shown, so an operator checking a new
            # school's address with curl can see that it resolved.
            out["school_id"] = sid
        return out

    @app.get("/api/v1/portal/schools")
    def schools(request: Request):
        return {"ok": True, "schools": _only(S().list_schools(), _host_school(request))}

    # ── One school's identity ──
    # Public, and answered before anyone signs in: a parent opening the portal
    # should see their own school's crest and name, not a generic page. The
    # desktop projects this (see electron/server/sync/outbox.js
    # `enqueueSchoolProfile`), so the portal and the app on the school Wi-Fi
    # draw the same crest and offer the same contact numbers.
    #
    # A school that has not yet pushed one falls back to its name, which is all
    # the portal has ever had — no worse than before, and never an error.
    @app.get("/api/v1/portal/branding")
    def portal_branding(school_id: str = ""):
        if not school_id:
            return _err(400, "school_id is required")
        name = next((s["name"] for s in S().list_schools() if str(s["school_id"]) == str(school_id)), None)
        if name is None:
            return _err(404, "Unknown school")
        rec = next((s["payload"] for s in S().list_snapshots(school_id, "school_profile")
                    if s.get("payload")), None)
        if not rec:
            return {"ok": True, "school": {"name": name}, "contact": {}, "logo": None,
                    "currency": "GHS", "theme": {}}
        school = dict(rec.get("school") or {})
        school.setdefault("name", name)
        return {
            "ok": True,
            "school": school,
            "contact": rec.get("contact") or {},
            "logo": rec.get("logo"),
            "currency": rec.get("currency") or "GHS",
            # The colours the school chose on its own desktop, projected up with
            # the crest. A portal that draws the school's badge in somebody
            # else's violet is a portal parents do not trust.
            "theme": rec.get("theme") or {},
        }

    @app.post("/api/v1/portal/login")
    async def login(request: Request):
        body = await _json(request)
        if not body.get("school_id") or not body.get("identifier") or not body.get("password"):
            return _err(400, "school, identifier and password are required")
        if ratelimit.limited(request, "parent", body.get("identifier")):
            return _err(429, "Too many attempts. Try again shortly.")
        auths = S().list_snapshots(body["school_id"], "parent_auth")
        np = pauth.norm_phone(body["identifier"])
        em = str(body["identifier"]).strip().lower()
        rec = next((a["payload"] for a in auths if a["payload"] and a["payload"].get("is_active")
                    and (pauth.norm_phone(a["payload"].get("phone")) == np
                         or (a["payload"].get("email") or "").lower() == em)), None)
        if not rec or not pauth.verify_password(body["password"], rec.get("password_hash")):
            return _err(401, "Invalid credentials.")
        token = pauth.sign_token({"school_id": body["school_id"], "parent_id": rec["parent_id"]})
        return {"ok": True, "token": token,
                "parent": {"full_name": rec.get("full_name"), "phone": rec.get("phone"), "email": rec.get("email")}}

    # ── One sign-in box (public) ──
    # The app used to ask "parent or staff?" before it asked who you were.
    # Nobody answers that at a school gate, and getting it wrong reads as a
    # wrong password. A staff username is matched first, then a parent's phone
    # or email, and the reply says which surface the account belongs to. A match
    # ends it, so an account is never authenticated twice against two different
    # passwords.
    @app.post("/api/v1/signin")
    async def signin(request: Request):
        body = await _json(request)
        identifier = str(body.get("identifier") or body.get("username") or "").strip()
        if not body.get("school_id") or not identifier or not body.get("password"):
            return _err(400, "school, identifier and password are required")
        if ratelimit.limited(request, "signin", identifier):
            return _err(429, "Too many attempts. Try again shortly.")

        staff_rec = staff_api.find_staff_by_username(S(), body["school_id"], identifier)
        if staff_rec and staff_api.verify_staff_password(body["password"], staff_rec.get("password_hash")):
            return {"ok": True, "role": "staff",
                    "token": staff_api.sign_staff_token(body["school_id"], staff_rec["user_id"]),
                    "user": {"id": staff_rec["user_id"], "full_name": staff_rec.get("full_name"),
                             "username": staff_rec.get("username")}}

        auths = S().list_snapshots(body["school_id"], "parent_auth")
        np = pauth.norm_phone(identifier)
        em = identifier.lower()
        rec = next((a["payload"] for a in auths if a["payload"] and a["payload"].get("is_active")
                    and (pauth.norm_phone(a["payload"].get("phone")) == np
                         or (a["payload"].get("email") or "").lower() == em)), None)
        if rec and pauth.verify_password(body["password"], rec.get("password_hash")):
            return {"ok": True, "role": "parent",
                    "token": pauth.sign_token({"school_id": body["school_id"], "parent_id": rec["parent_id"]}),
                    "parent": {"full_name": rec.get("full_name"), "phone": rec.get("phone"),
                               "email": rec.get("email")}}

        # One message for both tables. Saying "that username exists but the
        # password is wrong" tells an outsider which accounts are real.
        return _err(401, "Those details did not match an account. Check and try again.")

    # ── Parent-token portal ──
    @app.get("/api/v1/portal/me")
    def me(authorization: str = Header(None)):
        claims, rec = require_parent(authorization)
        return {"ok": True, "parent": {"full_name": rec.get("full_name"), "phone": rec.get("phone"), "email": rec.get("email")},
                "school": S().get_school(claims["school_id"])}

    @app.get("/api/v1/portal/children")
    def children(authorization: str = Header(None)):
        claims, rec = require_parent(authorization)
        # A withdrawn pupil is pushed up as a tombstone: the row stays so its
        # version keeps counting, but its payload is emptied. Skipping the empty
        # ones is what actually removes the child from the parent's app — and it
        # is a skip rather than a `null` in the list, which is what the app would
        # otherwise be handed and would draw as a blank card.
        by_key = {s["entity_key"]: s["payload"]
                  for s in S().list_snapshots(claims["school_id"], "student_snapshot")
                  if s.get("payload")}
        kids = [by_key[k] for k in (rec.get("student_keys") or []) if k in by_key]
        return {"ok": True, "children": kids}

    # ── A report card, with the school's computer off ───────────────────
    # The desktop publishes the finished document for a term that has ENDED
    # (see electron/server/sync/outbox.js). A closed term's card does not
    # change, so it is projected once; the current term's is never projected at
    # all, and asking for it still says the school's computer is needed — which
    # is the truth rather than a stale document with this morning's marks
    # missing from it.
    @app.get("/api/v1/portal/report-card")
    def portal_report_card(student_id: str = "", term_id: str = "",
                           authorization: str = Header(None)):
        claims, rec = require_parent(authorization)
        if not student_id or f"student:{student_id}" not in set(rec.get("student_keys") or []):
            return _err(403, "Not your child.")

        cards = [s for s in S().list_snapshots(claims["school_id"], "report_card")
                 if s.get("payload")
                 and str((s["payload"] or {}).get("student_id")) == str(student_id)]
        if term_id:
            cards = [c for c in cards if str(c["payload"].get("term_id")) == str(term_id)]
        if not cards:
            return _err(404, "No report card has been published for this child yet. "
                             "Report cards become available once the term has ended.")
        # Newest first, so asking without a term gets the most recent one.
        cards.sort(key=lambda c: str((c["payload"] or {}).get("generated_at") or ""), reverse=True)
        p = cards[0]["payload"]
        return {"ok": True, "student_id": p.get("student_id"), "term_id": p.get("term_id"),
                "term_label": p.get("term_label"), "student_name": p.get("student_name"),
                "generated_at": p.get("generated_at"), "document": p.get("document")}

    @app.get("/api/v1/portal/report-cards")
    def portal_report_cards(student_id: str = "", authorization: str = Header(None)):
        """Which terms have a card waiting, without shipping the documents."""
        claims, rec = require_parent(authorization)
        mine = set(rec.get("student_keys") or [])
        out = []
        for s in S().list_snapshots(claims["school_id"], "report_card"):
            p = s.get("payload") or {}
            if f"student:{p.get('student_id')}" not in mine:
                continue
            if student_id and str(p.get("student_id")) != str(student_id):
                continue
            out.append({"student_id": p.get("student_id"), "term_id": p.get("term_id"),
                        "term_label": p.get("term_label"),
                        "student_name": p.get("student_name"),
                        "generated_at": p.get("generated_at")})
        out.sort(key=lambda c: str(c.get("generated_at") or ""), reverse=True)
        return {"ok": True, "report_cards": out}

    @app.get("/api/v1/portal/announcements")
    def announcements(authorization: str = Header(None)):
        claims, rec = require_parent(authorization)
        mine = set(rec.get("student_keys") or [])
        items = [s["payload"] for s in S().list_snapshots(claims["school_id"], "announcement")
                 if s["payload"] and s["payload"].get("is_active")
                 and (s["payload"].get("audience") == "all"
                      or (s["payload"].get("audience") == "student" and f"student:{s['payload'].get('student_id')}" in mine))]
        items.sort(key=lambda a: str(a.get("created_at")), reverse=True)
        return {"ok": True, "announcements": items}

    @app.get("/api/v1/portal/receipts")
    def receipts(authorization: str = Header(None)):
        claims, rec = require_parent(authorization)
        mine = set(rec.get("student_keys") or [])
        rcs = [s["payload"] for s in S().list_snapshots(claims["school_id"], "receipt")
               if s["payload"] and f"student:{s['payload'].get('student_id')}" in mine]
        rcs.sort(key=lambda r: str(r.get("date")), reverse=True)
        return {"ok": True, "receipts": rcs}

    @app.get("/api/v1/portal/messages")
    def messages(authorization: str = Header(None)):
        claims, rec = require_parent(authorization)
        threads = [s["payload"] for s in S().list_snapshots(claims["school_id"], "message_thread")
                   if s["payload"] and s["payload"].get("parent_id") == claims["parent_id"]]
        threads.sort(key=lambda t: str(t.get("last_message_at") or ""), reverse=True)
        return {"ok": True, "threads": threads}

    # ── Settling a bill over the internet ──
    # What the parent's app asks before it draws the screen: is there a gateway
    # here at all, what is owed, and what the school's own channels are for a
    # school that has not switched one on.
    @app.get("/api/v1/portal/payment-options")
    def payment_options(student_id: str = None, authorization: str = Header(None)):
        claims, rec = require_parent(authorization)
        if not student_id or f"student:{student_id}" not in set(rec.get("student_keys") or []):
            return _err(403, "Not your child.")
        child = next((s["payload"] for s in S().list_snapshots(claims["school_id"], "student_snapshot")
                      if s["entity_key"] == f"student:{student_id}"), None)
        profile = next((s["payload"] for s in S().list_snapshots(claims["school_id"], "school_profile")
                        if s.get("payload")), {}) or {}
        fees = (child or {}).get("fees") or {}
        contact = profile.get("contact") or {}
        return {
            "ok": True,
            "balance": float(fees.get("balance") or 0),
            "currency": profile.get("currency") or "GHS",
            "online": cloud_payments.availability(S(), claims["school_id"]),
            "offline": {
                "declare": True,
                "whatsapp": contact.get("whatsapp") or contact.get("phone") or "",
                "phone": contact.get("phone") or "",
            },
        }

    @app.post("/api/v1/portal/pay")
    async def portal_pay(request: Request, authorization: str = Header(None)):
        claims, rec = require_parent(authorization)
        if ratelimit.limited(request, "pay", str(claims["parent_id"])):
            return _err(429, "Too many attempts. Try again shortly.")
        body = await _json(request)
        return _send(cloud_payments.create_checkout(
            S(), claims["school_id"], claims["parent_id"], body.get("student_id"),
            body.get("amount"), rec.get("email"), set(rec.get("student_keys") or [])))

    # Where the app comes back to. It does not take the app's word that the
    # payment worked — it asks the gateway. So a phone that never returns costs
    # nothing: the webhook settles it regardless.
    @app.get("/api/v1/portal/payments/{reference}")
    def portal_payment_status(reference: str, authorization: str = Header(None)):
        claims, rec = require_parent(authorization)
        return _send(cloud_payments.status(S(), claims["school_id"], reference,
                                           set(rec.get("student_keys") or [])))

    # A payment made at the bank, declared. Not a payment: a message with a
    # number on it, which the office confirms against its own statement. It
    # reaches the desktop as a pending intent and nothing more.
    @app.post("/api/v1/portal/declare-payment")
    async def portal_declare(request: Request, authorization: str = Header(None)):
        claims, rec = require_parent(authorization)
        body = await _json(request)
        student_id = str(body.get("student_id") or "")
        if not student_id or f"student:{student_id}" not in set(rec.get("student_keys") or []):
            return _err(403, "Not your child.")
        try:
            amount = float(body.get("amount"))
        except (TypeError, ValueError):
            amount = 0
        if amount <= 0:
            return _err(400, "Enter the amount you paid.")
        reference = str(body.get("reference") or "").strip()[:80]
        if not reference:
            return _err(400, "Enter the transaction or deposit reference, so the office can find it.")
        if ratelimit.limited(request, "declare", str(claims["parent_id"])):
            return _err(429, "Too many attempts. Try again shortly.")
        channel = body.get("channel")
        S().enqueue_change(claims["school_id"], {
            "type": "payment_declared",
            "payload": {
                "student_id": student_id, "parent_id": claims["parent_id"], "amount": amount,
                "channel": channel if channel in ("bank", "mobile_money", "cash") else "bank",
                "reference": reference, "notes": str(body.get("notes") or "")[:300],
                "declared_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            },
        })
        return {"ok": True,
                "message": "The office has it. Your account updates once they confirm it against the school’s statement."}

    @app.post("/api/v1/portal/profile")
    async def profile(request: Request, authorization: str = Header(None)):
        claims, rec = require_parent(authorization)
        body = await _json(request)
        patch = {}
        if isinstance(body.get("full_name"), str):
            patch["full_name"] = body["full_name"]
        if isinstance(body.get("email"), str):
            patch["email"] = body["email"]
        if not patch:
            return _err(400, "Nothing to update.")
        S().upsert_snapshot(claims["school_id"], {
            "entity_type": "parent_auth", "entity_key": f"parent:{claims['parent_id']}",
            "uuid": rec.get("uuid"), "op": "upsert", "version": (rec.get("version") or 1) + 1,
            "payload": {**rec, **patch}})
        S().enqueue_change(claims["school_id"], {"type": "parent_update", "payload": {"parent_id": claims["parent_id"], **patch}})
        return {"ok": True}

    # ── School-key: sync ──
    # ── Staff: what lets a teacher work with the school's desktop switched off ──
    # The account, its password hash and its permissions are all projected up
    # by that desktop; the cloud only verifies, serves the read model, and
    # queues writes for the desktop to apply.
    def require_staff(authorization):
        token = authorization[7:] if authorization and authorization.startswith("Bearer ") else None
        claims = staff_api.staff_claims(token)
        if not claims:
            raise HTTPException(status_code=401, detail={"ok": False, "error": "Please sign in."})
        rec = staff_api.load_staff(S(), claims["school_id"], claims["user_id"])
        # Deactivated on the desktop and re-projected: the session dies with the
        # next request rather than lasting until the token expires.
        if not rec:
            raise HTTPException(status_code=401, detail={"ok": False, "error": "Account unavailable."})
        return claims, rec

    def _deny():
        return JSONResponse(status_code=403, content={"ok": False, "error": "Access denied."})

    def _send(result):
        if result.get("ok"):
            return result
        return JSONResponse(status_code=result.get("status", 400),
                            content={"ok": False, "error": result.get("error", "Bad request.")})

    @app.post("/api/v1/staff/login")
    async def staff_login(request: Request):
        body = await _json(request)
        if not body.get("school_id") or not body.get("username") or not body.get("password"):
            return _err(400, "school, username and password are required")
        if ratelimit.limited(request, "staff", body.get("username")):
            return _err(429, "Too many attempts. Try again shortly.")
        rec = staff_api.find_staff_by_username(S(), body["school_id"], body["username"])
        if not rec or not staff_api.verify_staff_password(body["password"], rec.get("password_hash")):
            return _err(401, "Invalid username or password.")
        return {
            "ok": True,
            "token": staff_api.sign_staff_token(body["school_id"], rec["user_id"]),
            "user": {"id": rec["user_id"], "full_name": rec.get("full_name"), "username": rec.get("username")},
        }

    @app.get("/api/v1/staff/me")
    def staff_me(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        # Which portals this account holds, from the same rules the desktop
        # applies. One of them cannot be served from here at all — the app is
        # told which, and why, rather than handed a door that opens onto an
        # error.
        held = []
        for entry in portal_model.portal_list_for(rec):
            if entry["key"] == "system":
                held.append({**entry, "available": False,
                             "reason": "Administered on the school's own network."})
            else:
                held.append({**entry, "available": True})
        return {
            "ok": True, "role": "staff", "mode": "cloud",
            "user": {"id": rec["user_id"], "full_name": rec.get("full_name"),
                     "username": rec.get("username"), "staff_id": rec.get("staff_id")},
            "designation": rec.get("designation"), "is_admin": bool(rec.get("is_admin")),
            "must_change_password": bool(rec.get("must_change_password")),
            "permissions": rec.get("permissions") or {}, "school": S().get_school(claims["school_id"]),
            "portals": held,
            "home_portal": portal_model.home_portal(rec),
        }

    # ── The finance office and the administration, off-LAN ──
    # Summaries the desktop projected, and the two approvals that move no
    # money. See app/office.py for what is deliberately absent.
    @app.get("/api/v1/staff/finance/overview")
    def staff_finance_overview(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(office.finance_overview(S(), claims["school_id"], rec))

    @app.get("/api/v1/staff/finance/debtors")
    def staff_finance_debtors(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(office.finance_debtors(S(), claims["school_id"], rec))

    @app.get("/api/v1/staff/admin/overview")
    def staff_admin_overview(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(office.admin_overview(S(), claims["school_id"], rec))

    @app.get("/api/v1/staff/admin/approvals")
    def staff_admin_approvals(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(office.approvals(S(), claims["school_id"], rec))

    @app.post("/api/v1/staff/admin/leave/decision")
    async def staff_leave_decision(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(office.submit_decision(S(), claims["school_id"], rec, "leave", await _json(request)))

    @app.post("/api/v1/staff/admin/lesson-note/decision")
    async def staff_note_decision(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(office.submit_decision(S(), claims["school_id"], rec, "lesson_note", await _json(request)))

    # Taking money, and the system portal, are not served from here at all.
    # Answered plainly so the app can say why rather than 404.
    @app.get("/api/v1/staff/finance/collections")
    @app.post("/api/v1/staff/finance/collections")
    @app.get("/api/v1/staff/finance/payroll")
    def staff_finance_host_only(authorization: str = Header(None)):
        require_staff(authorization)
        return JSONResponse(status_code=400, content={
            "ok": False, "host_only": True,
            "error": "The school's own system records money and runs payroll. Connect on the school Wi-Fi."})

    @app.get("/api/v1/staff/system/{rest:path}")
    @app.post("/api/v1/staff/system/{rest:path}")
    def staff_system_host_only(rest: str, authorization: str = Header(None)):
        require_staff(authorization)
        return JSONResponse(status_code=400, content={
            "ok": False, "host_only": True,
            "error": "Accounts, access and the audit trail are administered on the school's own network."})

    @app.get("/api/v1/staff/dashboard")
    def staff_dashboard(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "dashboard", "view"):
            return _deny()
        return _send(staff_api.dashboard(S(), claims["school_id"], rec))

    @app.get("/api/v1/staff/students")
    def staff_students(classId: str = None, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "students", "view"):
            return _deny()
        return _send(staff_api.students(S(), claims["school_id"], classId, rec))

    @app.get("/api/v1/staff/debtors")
    def staff_debtors(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "fees", "view"):
            return _deny()
        return _send(staff_api.debtors(S(), claims["school_id"]))

    @app.get("/api/v1/staff/classes")
    def staff_classes(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can_any(rec, [("students", "view"), ("academics", "view"), ("canteen", "view")]):
            return _deny()
        return _send(staff_api.classes(S(), claims["school_id"], rec))

    @app.get("/api/v1/staff/attendance")
    def staff_attendance(classId: str = None, date: str = None, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can_any(rec, [("students", "view"), ("academics", "view")]):
            return _deny()
        if not classId or not date:
            return _err(400, "classId and date are required.")
        return _send(staff_api.attendance_sheet(S(), claims["school_id"], classId, date, rec))

    @app.post("/api/v1/staff/attendance")
    async def staff_attendance_post(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can_any(rec, [("students", "edit"), ("academics", "edit")]):
            return _deny()
        return _send(staff_api.submit_attendance(S(), claims["school_id"], rec, await _json(request)))

    @app.get("/api/v1/staff/scores/subjects")
    def staff_score_subjects(classId: str = None, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "academics", "view"):
            return _deny()
        if not classId:
            return _err(400, "classId is required.")
        return _send(staff_api.score_subjects(S(), claims["school_id"], classId, rec))

    @app.get("/api/v1/staff/scores")
    def staff_scores(classId: str = None, subjectId: str = None, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "academics", "view"):
            return _deny()
        if not classId or not subjectId:
            return _err(400, "classId and subjectId are required.")
        return _send(staff_api.score_sheet(S(), claims["school_id"], classId, subjectId, rec))

    @app.post("/api/v1/staff/scores")
    async def staff_scores_post(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "academics", "edit"):
            return _deny()
        return _send(staff_api.submit_scores(S(), claims["school_id"], rec, await _json(request)))

    @app.get("/api/v1/staff/canteen/student/{student_id}")
    def staff_canteen_student(student_id: str, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "canteen", "view"):
            return _deny()
        return _send(staff_api.canteen_student(S(), claims["school_id"], student_id, rec))

    @app.post("/api/v1/staff/canteen/collect")
    async def staff_canteen_collect(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "canteen", "create"):
            return _deny()
        return _send(staff_api.submit_canteen(S(), claims["school_id"], rec, await _json(request)))

    @app.get("/api/v1/staff/timetable/mine")
    def staff_timetable(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.timetable_mine(S(), claims["school_id"], rec))

    @app.get("/api/v1/staff/homework")
    def staff_homework(classId: str = None, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "academics", "view"):
            return _deny()
        if not classId:
            return _err(400, "classId is required.")
        return _send(staff_api.homework_for_class(S(), claims["school_id"], classId, rec))

    @app.post("/api/v1/staff/homework")
    async def staff_homework_post(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "academics", "edit"):
            return _deny()
        return _send(staff_api.submit_homework(S(), claims["school_id"], rec, await _json(request)))

    @app.get("/api/v1/staff/subjects")
    def staff_subjects(classId: str = None, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "academics", "view"):
            return _deny()
        return _send(staff_api.all_subjects(S(), claims["school_id"], rec, classId))

    @app.get("/api/v1/staff/students/{student_id}/parents")
    def staff_student_parents(student_id: str, authorization: str = Header(None)):
        # Contacts live on the roster as guardian names and numbers; the portal
        # has no parent accounts to start a thread against, so this answers
        # empty rather than pretending otherwise.
        _claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "notifications", "view"):
            return _deny()
        return {"ok": True, "parents": []}

    @app.get("/api/v1/staff/students/{student_id}")
    def staff_student(student_id: str, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "students", "view"):
            return _deny()
        return _send(staff_api.student_profile(S(), claims["school_id"], student_id, rec))

    @app.get("/api/v1/staff/attendance/history")
    def staff_attendance_history(classId: str = None, days: int = 30, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can_any(rec, [("students", "view"), ("academics", "view")]):
            return _deny()
        if not classId:
            return _err(400, "classId is required.")
        return _send(staff_api.attendance_history(S(), claims["school_id"], classId, days, rec))

    @app.get("/api/v1/staff/assessments")
    def staff_assessments(classId: str = None, subjectId: str = None, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "academics", "view"):
            return _deny()
        if not classId or not subjectId:
            return _err(400, "classId and subjectId are required.")
        return _send(staff_api.assessment_sheet(S(), claims["school_id"], classId, subjectId, rec))

    @app.post("/api/v1/staff/assessments")
    async def staff_assessments_post(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "academics", "edit"):
            return _deny()
        return _send(staff_api.submit_assessments(S(), claims["school_id"], rec, await _json(request)))

    @app.post("/api/v1/staff/assessments/column")
    async def staff_assessment_column(request: Request, authorization: str = Header(None)):
        # The desktop numbers the column; marks queued against an id this side
        # invented would arrive pointing at nothing.
        require_staff(authorization)
        return _err(400, "Adding an assessment column needs the school's own system. "
                         "Connect on the school Wi-Fi to add one; marks against the columns "
                         "already there save from anywhere.")

    @app.get("/api/v1/staff/results")
    def staff_results(classId: str = None, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "academics", "view"):
            return _deny()
        if not classId:
            return _err(400, "classId is required.")
        return _send(staff_api.results_broadsheet(S(), claims["school_id"], classId, rec))

    @app.get("/api/v1/staff/results/student/{student_id}")
    def staff_student_report(student_id: str, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "academics", "view"):
            return _deny()
        return _send(staff_api.student_report(S(), claims["school_id"], student_id, rec))

    @app.post("/api/v1/staff/results/remarks")
    async def staff_remarks(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "academics", "edit"):
            return _deny()
        return _send(staff_api.submit_remarks(S(), claims["school_id"], rec, await _json(request)))

    @app.get("/api/v1/staff/canteen/class")
    def staff_canteen_class(classId: str = None, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        if not staff_api.can(rec, "canteen", "view"):
            return _deny()
        if not classId:
            return _err(400, "classId is required.")
        return _send(staff_api.canteen_class(S(), claims["school_id"], classId, rec))

    @app.get("/api/v1/staff/lesson-notes")
    def staff_lesson_notes(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.lesson_notes(S(), claims["school_id"], rec))

    @app.post("/api/v1/staff/lesson-notes")
    async def staff_lesson_note_post(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.submit_lesson_note(S(), claims["school_id"], rec, await _json(request)))

    @app.get("/api/v1/staff/lesson-notes/{note_id}")
    def staff_lesson_note(note_id: str, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.lesson_note(S(), claims["school_id"], rec, note_id))

    @app.get("/api/v1/staff/hr/me")
    def staff_hr_me(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.staff_profile(S(), claims["school_id"], rec))

    @app.get("/api/v1/staff/hr/attendance")
    def staff_hr_attendance(month: int = None, year: int = None, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        prof = staff_api.staff_profile(S(), claims["school_id"], rec)
        today = datetime.date.today()
        m, y = month or today.month, year or today.year
        prefix = f"{y}-{m:02d}"
        days = [d for d in (prof.get("attendance") or []) if str(d.get("date") or "").startswith(prefix)]
        return {"ok": True, "has_staff": prof.get("has_staff"), "month": m, "year": y, "days": days,
                "summary": {"present": len([d for d in days if d.get("status") == "present"]),
                            "recorded": len(days)}}

    @app.post("/api/v1/staff/hr/clock")
    async def staff_hr_clock(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.submit_clock(S(), claims["school_id"], rec, await _json(request)))

    @app.get("/api/v1/staff/hr/leave")
    def staff_hr_leave(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        prof = staff_api.staff_profile(S(), claims["school_id"], rec)
        return {"ok": True, "has_staff": prof.get("has_staff"), "requests": prof.get("leave_requests") or []}

    @app.post("/api/v1/staff/hr/leave")
    async def staff_hr_leave_post(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.submit_leave(S(), claims["school_id"], rec, await _json(request)))

    @app.get("/api/v1/staff/hr/payslips")
    def staff_hr_payslips(year: int = None, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        prof = staff_api.staff_profile(S(), claims["school_id"], rec)
        slips = prof.get("payslips") or []
        if year:
            slips = [x for x in slips if x.get("year") == year]
        return {"ok": True, "has_staff": prof.get("has_staff"), "payslips": slips}

    @app.get("/api/v1/staff/messages")
    def staff_messages(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.staff_threads(S(), claims["school_id"], rec))

    @app.post("/api/v1/staff/messages")
    async def staff_messages_post(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.submit_message(S(), claims["school_id"], rec, await _json(request)))

    @app.get("/api/v1/staff/messages/{thread_uuid}")
    def staff_message(thread_uuid: str, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.staff_thread(S(), claims["school_id"], rec, thread_uuid))

    @app.get("/api/v1/staff/announcements")
    def staff_announcements(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.announcements(S(), claims["school_id"], rec))

    @app.post("/api/v1/staff/announcements")
    async def staff_announcements_post(request: Request, authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.submit_announcement(S(), claims["school_id"], rec, await _json(request)))

    @app.get("/api/v1/staff/pending")
    def staff_pending(authorization: str = Header(None)):
        claims, rec = require_staff(authorization)
        return _send(staff_api.pending_summary(S(), claims["school_id"], rec))

    @app.get("/api/v1/sync/ping")
    def ping(x_school_key: str = Header(None)):
        school = require_school(x_school_key)
        return {"ok": True, "school": {"id": school["school_id"], "name": school["name"]}}

    @app.post("/api/v1/activate")
    async def activate_install(request: Request):
        """Activate an installation by signing in — the Adobe and Filmora model.

        The whole funnel this belongs to:

            1. website: choose a plan, register, give payment details
               (a trial charges GHS 0 and still takes the details — §7)
            2. website: download the installer, which is the SAME file for
               everybody. There are no per-customer builds and nothing to
               keep secret in one.
            3. this: the installed app asks for the email and password from
               step 1, and receives this machine's own credential and a
               signed licence lease.

        So the download is free and useless, and the account is what is worth
        anything — which is the arrangement every paid desktop product has
        settled on, because a build that has to be kept secret is a build that
        leaks once and is then worthless forever.

        The machine takes a seat (`billing/devices.py`). A school that has run
        out is told which machines are using them rather than merely refused.
        """
        from . import identity
        from .billing import devices as device_lib
        from .billing import licence as licence_lib
        from .billing.repo import repo_for

        body = await _json(request)
        if ratelimit.limited(request, "activate", body.get("email")):
            return JSONResponse(status_code=429, content={
                "ok": False, "error": "Too many attempts. Try again shortly."})

        signed_in = identity.sign_in(S(), email=body.get("email"),
                                     password=body.get("password"),
                                     school_id=body.get("school_id"),
                                     source=_client_addr(request))
        if not signed_in.get("ok"):
            if signed_in.get("choose"):
                return JSONResponse(status_code=300, content={
                    "ok": False, "choose": True, "error": signed_in["error"],
                    "schools": signed_in["schools"]})
            return JSONResponse(status_code=signed_in.get("status", 401),
                                content={"ok": False,
                                         "error": signed_in.get("error", "Sign-in failed.")})

        school_id = signed_in["school_id"]
        repo = repo_for(S())
        claimed = device_lib.claim(
            S(), repo, school_id, body.get("device"),
            label=body.get("label") or "", platform=body.get("platform") or "",
            app=body.get("app") or "desktop", app_version=body.get("app_version") or "",
            actor=(signed_in.get("user") or {}).get("username") or signed_in.get("school_id"),
            build_id=str(body.get("build") or ""),
            remote_addr=_client_addr(request))
        if not claimed.get("ok"):
            return JSONResponse(status_code=claimed.get("status", 409),
                                content={k: v for k, v in claimed.items() if k != "status"})

        lease = licence_lib.issue(S(), repo, school_id,
                                  device=str(body.get("device") or ""),
                                  build_id=str(body.get("build") or ""))
        platform_api.audit(S(), "install_activated", actor="desktop", school_id=school_id,
                           detail=f'{claimed["device"].get("label") or "a computer"} activated.',
                           remote_addr=_client_addr(request))
        return {
            "ok": True,
            "school": signed_in["school"],
            "school_id": school_id,
            # THIS MACHINE's credential, not the school's shared key. It is
            # shown exactly once, here, and is what the installation stores.
            "device_token": claimed["token"],
            "device": claimed["device"],
            "returning": bool(claimed.get("returning")),
            # WHO activated. The desktop needs this to create the one local
            # account it starts with: the administrator has just been
            # authenticated here, against the school the Super Admin created,
            # so the desktop can materialise them locally from a verified
            # identity rather than asking them to invent a second one.
            #
            # Without it an activated desktop has a school id, a licence and no
            # account — nobody to sign in as, and nothing to do until the sync
            # engine brings the staff down.
            "user": signed_in.get("user"),
            "designation": signed_in.get("designation"),
            "must_change_password": signed_in.get("must_change_password"),
            "licence": lease.get("licence"),
            "token": lease.get("token"),
            "entitlement": signed_in.get("entitlement"),
            "seats": device_lib.summary(repo, school_id),
        }

    @app.post("/api/v1/licence")
    async def licence_lease(request: Request, x_school_key: str = Header(None)):
        """A fresh signed lease for the desktop that asked (see billing/licence.py).

        The same school key the desktop already syncs with — no second
        credential to configure, and a school that can sync can renew its
        licence, which is exactly the set of schools that should be able to.

        Deliberately a POST despite reading nothing: it mints a new signed
        token each time, and a GET that changes what the caller holds is a GET
        that ends up cached by something.
        """
        from .billing import devices as device_lib
        from .billing import licence as licence_lib
        from .billing.repo import repo_for
        school = require_school(x_school_key, request)
        body = await _json(request)
        repo = repo_for(S())
        device = str(body.get("device") or "")

        # A machine somebody deactivated from Billing gets no more leases. Its
        # stored one runs out on its own schedule and it drops to read-only —
        # the same door every other lapse goes through, rather than a second
        # mechanism that would need its own explaining.
        if device and device_lib.revoked(repo, school["school_id"], device):
            return JSONResponse(status_code=403, content={
                "ok": False, "reason": "deactivated",
                "error": "This computer has been deactivated from the school's "
                         "Billing page. Sign in again to activate it."})

        device_lib.touch(repo, school["school_id"], device, _client_addr(request))
        build_id = str(body.get("build") or "")
        verdict = licence_lib.build_verdict(repo, build_id)

        # What the installation's own scattered checks noticed since it last
        # spoke to us (electron/licence/sentinel.js). Recorded here, where it
        # cannot be patched away, and acted on by the same setting that governs
        # a build mismatch — the two are the same finding by different routes.
        reported = str(body.get("integrity") or "").strip()[:60]
        if reported:
            platform_api.audit(
                S(), "integrity_reported", actor="desktop", outcome="flagged",
                school_id=school["school_id"],
                detail=f"A desktop reported its own licence checks disagreeing "
                       f"({reported}).",
                remote_addr=_client_addr(request))

        if verdict["state"] == "tampered":
            # Recorded on the PLATFORM's audit trail rather than the school's:
            # the school is very often the victim here (a "helpful" IT person,
            # a copy from a friend), and filling their own log with it teaches
            # them nothing and tells whoever did it that it was noticed.
            platform_api.audit(
                S(), "build_mismatch", actor="desktop", outcome="flagged",
                school_id=school["school_id"],
                detail=f'A desktop reported build {verdict.get("build", "?")[:16]}, '
                       "which is not one we published.",
                remote_addr=_client_addr(request))
        lease = licence_lib.issue(S(), repo, school["school_id"], device=device,
                                  build_id=build_id, integrity_report=reported)
        platform_api.audit(S(), "licence_issued", actor="desktop",
                           school_id=school["school_id"],
                           detail=f'Lease to {lease["licence"]["not_after"][:10]} '
                                  f'({lease["licence"]["access"]}).',
                           remote_addr=_client_addr(request))
        return lease

    @app.post("/api/v1/seals/draw")
    async def draw_seals(request: Request, x_school_key: str = Header(None)):
        """A batch of document seals for a school to carry offline.

        Drawn against the SAME credential the desktop already syncs with, and
        refused to a suspended school — which is the whole mechanism: a cracked
        copy runs perfectly and cannot mint one of these, because minting needs
        the signing key and that is here.
        """
        from .billing import seals as seal_lib
        from .billing.repo import repo_for
        school = require_school(x_school_key, request)
        body = await _json(request)
        result = seal_lib.draw(S(), repo_for(S()), school["school_id"],
                               kind=str(body.get("kind") or "receipt"),
                               count=body.get("count"),
                               device=str(body.get("device") or ""))
        if not result.get("ok"):
            return JSONResponse(status_code=result.get("status", 400),
                                content={k: v for k, v in result.items() if k != "status"})
        return result

    @app.post("/api/v1/seals/spend")
    async def spend_seals(request: Request, x_school_key: str = Header(None)):
        """Tell us a seal has been used, so a second use of it is caught.

        Best effort and reported in bulk on the next sync: a school offline for
        a fortnight is not prevented from issuing receipts, it simply has not
        told us yet. Sealing is what proves a document genuine; this is what
        catches the same seal appearing twice.
        """
        from .billing import seals as seal_lib
        from .billing.repo import repo_for
        school = require_school(x_school_key, request)
        body = await _json(request)
        repo = repo_for(S())
        done, clashes = 0, []
        for item in (body.get("spent") or [])[:1000]:
            outcome = seal_lib.spend(repo, school["school_id"],
                                     (item or {}).get("serial"),
                                     reference=(item or {}).get("reference") or "")
            if outcome.get("ok"):
                done += 1
            elif outcome.get("already"):
                clashes.append((item or {}).get("serial"))
        if clashes:
            platform_api.audit(
                S(), "seal_reused", actor="desktop", outcome="flagged",
                school_id=school["school_id"],
                detail=f"{len(clashes)} seal(s) were presented as used twice — "
                       "a restored backup, or a copied database.",
                remote_addr=_client_addr(request))
        return {"ok": True, "recorded": done, "reused": clashes}

    @app.get("/api/v1/verify/{serial}")
    def verify_document(serial: str, request: Request):
        """Is this receipt genuine? Asked by anybody, holding nothing.

        Deliberately says very little: that we sealed it, which school, and
        when. Never what the document said or who it was for — a page that
        leaks a pupil's fee history to whoever is holding a receipt code would
        be worse than having no verification at all.
        """
        from .billing import seals as seal_lib
        from .billing.repo import repo_for
        if ratelimit.limited(request, "verify", serial):
            return JSONResponse(status_code=429, content={
                "ok": False, "error": "Too many checks. Try again shortly."})
        return seal_lib.verify(S(), repo_for(S()), serial)

    @app.get("/api/v1/licence/key")
    def licence_public_key():
        """The verifying key, so a desktop build can be pointed at a private
        deployment. Public by nature — it checks signatures and cannot make
        them — and answered without a key so that a fresh install can fetch it
        before it has anything else."""
        from .billing import licence as licence_lib
        from .billing.repo import repo_for
        return {"ok": True, "public_key": licence_lib.public_key(repo_for(S())),
                "algorithm": "ed25519"}

    @app.post("/api/v1/sync/push")
    async def push(request: Request, x_school_key: str = Header(None)):
        school = require_school(x_school_key)
        body = await _json(request)
        accepted = []
        for r in (body.get("records") or []):
            if not r or not r.get("entity_type") or not r.get("entity_key"):
                continue
            S().upsert_snapshot(school["school_id"], r)
            if r.get("uuid"):
                accepted.append(r["uuid"])
        return {"ok": True, "accepted": accepted}

    @app.get("/api/v1/sync/pull")
    def pull(since: str = "0", x_school_key: str = Header(None)):
        school = require_school(x_school_key)
        res = S().changes_since(school["school_id"], since)
        return {"ok": True, "cursor": res["cursor"], "changes": res["changes"]}

    # ── the journal, both ways ────────────────────────────────────────────
    #
    # The two routes above are the OLD sync: a collapsing projection, one row
    # per entity, which is what a phone needs to show a dashboard and cannot
    # reconstruct a morning's work. These two are the real thing — the
    # transaction journal, entry by entry, which is what the brief's
    # requirements about ordering, resumability, idempotency and conflicts are
    # all actually about. See electron/server/sync/engine.js for the other end.
    #
    # Authenticated by the same header, which accepts a DEVICE token: the
    # machine's own credential rather than the school's shared key. That
    # matters here more than anywhere, because the device identity is what
    # stops a machine being handed back its own changes and what lets a second
    # desktop in the school be told about the first one's.

    @app.post("/api/v1/sync/journal")
    async def sync_journal_push(request: Request, x_school_key: str = Header(None)):
        school = require_school(x_school_key)
        body = await _json(request)
        entries = body.get("entries")
        if not isinstance(entries, list):
            return _err(400, "A push carries a list of entries.")
        if len(entries) > 1000:
            return _err(413, "Too many entries in one push. Send them in batches.")
        from .school import db as sdb
        from .school import sync as sync_lib
        db = sdb.SchoolDb(school["school_id"])
        if not db.exists():
            return _err(404, "That school has no database here.")
        device = school.get("device_id")
        try:
            return sync_lib.accept(db, entries, device=device)
        except Exception as exc:                        # pragma: no cover
            # A push that fails must say so rather than half-succeed quietly:
            # the desktop keeps every entry it was not told was accepted, which
            # is the whole of "never lose a transaction".
            return _err(500, "The push could not be applied.", detail=str(exc)[:300])

    @app.get("/api/v1/sync/journal")
    def sync_journal_pull(since: str = "0", limit: int = 500,
                          x_school_key: str = Header(None)):
        school = require_school(x_school_key)
        from .school import db as sdb
        from .school import sync as sync_lib
        db = sdb.SchoolDb(school["school_id"])
        if not db.exists():
            return _err(404, "That school has no database here.")
        return sync_lib.serve(db, since=since, device=school.get("device_id"), limit=limit)

    @app.post("/api/v1/sync/lease")
    async def sync_lease(request: Request, x_school_key: str = Header(None)):
        """A block of receipt or admission numbers for one machine.

        The thing that stops two computers both issuing receipt 101 while
        neither can see the other. The block is carved off the school's own
        counter — the same one the cloud issues from — so the cloud can never
        hand out a number inside a block it gave away.
        """
        school = require_school(x_school_key)
        body = await _json(request)
        from .school import db as sdb
        from .school import leases as lease_lib
        db = sdb.SchoolDb(school["school_id"])
        if not db.exists():
            return _err(404, "That school has no database here.")
        result = lease_lib.grant(db, body.get("kind"), body.get("size"),
                                 device=school.get("device_id"),
                                 floor=body.get("floor"))
        if not result.get("ok"):
            return _err(400, result.get("error") or "That lease could not be granted.")
        return result

    @app.get("/api/v1/sync/journal/status")
    def sync_journal_status(x_school_key: str = Header(None)):
        """What the school's sync screen shows about the cloud's side: how many
        entries it holds, what is waiting to apply, what is parked, and which of
        the school's machines is behind — answerable without asking the machine."""
        school = require_school(x_school_key)
        from .school import db as sdb
        from .school import sync as sync_lib
        db = sdb.SchoolDb(school["school_id"])
        if not db.exists():
            return _err(404, "That school has no database here.")
        return {"ok": True, **sync_lib.status(db)}

    # ── The gateway's webhook (public by necessity) ──
    # The gateway has no account here, so this route is open — and therefore
    # the most carefully guarded one in the service. The signature is checked
    # over the RAW bytes against the school's own secret before the body is
    # believed about anything, a bad one is answered 401 and nothing else, and
    # the amount is never read from the body: settlement asks the gateway
    # directly. See app/payments.py.
    @app.post("/api/v1/payments/webhook/{school_id}")
    async def payment_webhook(school_id: str, request: Request):
        raw = (await request.body()).decode("utf-8", "replace")
        cfg = cloud_payments.config(S(), school_id)
        if not cfg:
            return _err(401, "Unauthorized")
        headers = {k.lower(): v for k, v in request.headers.items()}
        # A provider that signs must sign. A provider that does not sign at all
        # — Hubtel, ExpressPay — cannot be refused on that basis, so its
        # delivery is treated as "go and ask", and `settle` asks. The amount has
        # never been read from a webhook body here and still is not.
        if cfg["signed_callbacks"] and not cloud_payments.verify_webhook(cfg, raw, headers):
            return _err(401, "Unauthorized")
        delivery = cloud_payments.read_webhook(cfg, raw, headers)
        if delivery.get("reference") and delivery.get("status") in ("succeeded", "check"):
            try:
                cloud_payments.settle(S(), school_id, delivery["reference"])
            except Exception:                            # pragma: no cover
                pass
        return {"ok": True}

    # ── The platform's OWN gateway webhook ──────────────────────────────
    # Not the route above. That one is a SCHOOL taking fees from a parent, with
    # the school's own key; this is NICKLAND taking a subscription from a
    # school, with Nickland's. They share no key, no reference and no table,
    # and keeping them apart is what stops a school's gateway secret from ever
    # being able to say a subscription was paid.
    @app.post("/api/v1/billing/webhook")
    async def billing_webhook(request: Request):
        from .billing import provider as billing_provider
        from .billing.repo import repo_for
        raw = (await request.body()).decode("utf-8", "replace")
        signature = (request.headers.get("x-paystack-signature")
                     or request.headers.get("x-signature") or "")
        result = billing_provider.handle_webhook(S(), repo_for(S()), raw, signature)
        if not result.get("ok"):
            return _err(result.get("status", 401), result.get("error", "Unauthorized"))
        return result

    # ── School-key: admin (portal backend / read model) ──
    # ── Nickland's own admin ────────────────────────────────────────────
    # Every other admin route is authenticated with a SCHOOL's key and can only
    # ever reach that school. These are the vendor's, and are the only way a
    # school comes into existence. A service with no PLATFORM_ADMIN_KEY set
    # refuses them all rather than falling back to something weaker.
    def _client_addr(request):
        """Best-effort, and labelled as such.

        Behind a proxy the socket address is the proxy's, so the forwarded
        header is preferred — while being exactly the header a caller can set
        themselves. It is recorded as a hint for an operator reading the log,
        never as an identity anything is decided on.
        """
        if request is None:
            return None
        try:
            fwd = request.headers.get("x-forwarded-for")
            if fwd:
                return fwd.split(",")[0].strip()[:64]
            return (request.client.host if request.client else None)
        except Exception:
            return None

    def require_platform(key):
        if not platform_api.platform_enabled():
            raise HTTPException(status_code=404, detail={
                "ok": False,
                "error": "This service has no platform administration configured."})
        if not platform_api.check_key(key):
            # The one that would matter most if it ever succeeded, so it is the
            # one most worth being able to count.
            platform_api.audit(
                S(), "platform_key_refused", actor="anonymous", outcome="refused",
                detail="A platform administration key was presented and refused.")
            raise HTTPException(status_code=401, detail={
                "ok": False, "error": "invalid platform key"})
        return True

    @app.get("/api/v1/platform/schools")
    def platform_schools(x_platform_key: str = Header(None)):
        require_platform(x_platform_key)
        return {"ok": True, "schools": platform_api.list_schools(S())}

    @app.post("/api/v1/platform/schools")
    async def platform_create_school(request: Request, x_platform_key: str = Header(None)):
        require_platform(x_platform_key)
        body = await _json(request)
        name = str(body.get("name") or "").strip()
        if not name:
            return _err(400, "A school name is required.")
        res = platform_api.provision_school(
            S(), name,
            school_id=(body.get("school_id") or None),
            seed=body.get("seed") is not False)
        return _send(res)

    @app.post("/api/v1/platform/schools/{school_id}/rotate-key")
    def platform_rotate_key(school_id: str, x_platform_key: str = Header(None)):
        require_platform(x_platform_key)
        return _send(platform_api.rotate_key(S(), school_id))

    @app.get("/api/v1/platform/audit")
    def platform_audit(limit: int = 200, school_id: str = None, refused: bool = False,
                       x_platform_key: str = Header(None)):
        require_platform(x_platform_key)
        return {"ok": True,
                "audit": S().list_audit(limit=limit, school_id=school_id, refused_only=refused)}

    @app.get("/api/v1/admin/snapshots")
    def admin_snapshots(type: str = None, x_school_key: str = Header(None)):
        school = require_school(x_school_key)
        return {"ok": True, "snapshots": S().list_snapshots(school["school_id"], type)}

    # The school's gateway, pushed by its own desktop when the school switches
    # internet payments on. Write only: there is no route that reads `secret`
    # back, and there must never be one. A school changing its key re-enters it
    # on the desktop, which is where it came from.
    @app.post("/api/v1/admin/payment-config")
    async def admin_payment_config(request: Request, x_school_key: str = Header(None)):
        school = require_school(x_school_key)
        body = await _json(request)
        if not hasattr(S(), "set_payment_config"):
            return _err(501, "This service does not hold gateway configuration.")
        gateway = str(body.get("gateway") or "none")
        if gateway != "none" and not str(body.get("secret") or ""):
            return _err(400, "A gateway needs its secret key.")
        S().set_payment_config(school["school_id"], None if gateway == "none" else {
            "gateway": gateway,
            "secret": str(body.get("secret")),
            "public_key": str(body.get("public_key") or ""),
            "base_url": str(body.get("base_url") or ""),
            "currency": str(body.get("currency") or "GHS"),
            "callback_url": str(body.get("callback_url") or ""),
            "min_amount": float(body.get("min_amount") or 1),
            "max_amount": float(body.get("max_amount") or 10000),
            "enabled": body.get("enabled") is not False,
        })
        return {"ok": True, "gateway": gateway, "configured": gateway != "none"}

    @app.post("/api/v1/admin/enqueue-change")
    async def admin_enqueue(request: Request, x_school_key: str = Header(None)):
        school = require_school(x_school_key)
        body = await _json(request)
        if not body.get("type"):
            return _err(400, "type required")
        cid = S().enqueue_change(school["school_id"], {"type": body["type"], "payload": body.get("payload", {})})
        return {"ok": True, "id": cid}

    # ── Static files (registered last, so this can never shadow the API) ──
    # Three interfaces come through here. Which one is decided by the hostname
    # first — that is the deployment shape the brief describes — and by an
    # explicit /welcome or /console prefix second, which is what makes a
    # single-hostname deployment and a laptop work at all.
    @app.get("/{full_path:path}")
    def web_app(full_path: str, request: Request):
        url_path = "/" + full_path
        if url_path.startswith("/api/"):
            raise HTTPException(status_code=404, detail={"ok": False, "error": "not found"})

        by_prefix, inner = site_files.interface_for_path(url_path)
        if by_prefix:
            served = _serve(by_prefix, inner)
            if served:
                return served
            raise HTTPException(status_code=404, detail={
                "ok": False,
                "error": f"The {by_prefix} is not part of this build."})

        wanted = _interface(request)
        if wanted:
            served = _serve(wanted, url_path)
            if served:
                return served

        if not webapp.is_available():
            raise HTTPException(status_code=404, detail={"ok": False, "error": "not found"})

        found = webapp.resolve(url_path)
        if found:
            return FileResponse(found, media_type=webapp.content_type(found), headers={
                "Cache-Control": webapp.cache_header(url_path),
                "X-Content-Type-Options": "nosniff",
            })

        # Single-page output: /parent/child/7 and every other client-side route
        # has no file of its own, so unmatched paths get the shell and the
        # router takes it from there. A path that plainly wants a file gets a
        # 404 rather than HTML pretending to be a script.
        if not os.path.splitext(url_path)[1]:
            return FileResponse(webapp.shell(), media_type="text/html; charset=utf-8",
                                headers={"Cache-Control": "no-cache"})
        raise HTTPException(status_code=404, detail={"ok": False, "error": "not found"})

    return app


async def _json(request: Request):
    try:
        return await request.json()
    except Exception:
        return {}


def _err(code, msg):
    return JSONResponse(status_code=code, content={"ok": False, "error": msg})


# Module-level app for `uvicorn app.main:app`.
app = create_app()
