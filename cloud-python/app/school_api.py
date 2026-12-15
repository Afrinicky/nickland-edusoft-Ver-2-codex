"""The online school — the whole of it, over HTTP.

Everything the offline system does, reachable from a browser or a phone, with
access control that is stricter than the desktop's rather than looser. The
desktop sits in a locked office; this is on the internet, and the difference
shows up in four places:

  1. THE PORTAL IS CHECKED AS WELL AS THE PERMISSION. A route belongs to a
     portal, and an account that may not enter that portal is refused before
     the module permission is even consulted. What you cannot do, you cannot
     see — and you cannot reach it by typing its address either.
  2. EVERY REQUEST RE-RESOLVES THE ACCOUNT. The permission map, the designation
     and the teaching scope are read from the database on every call, so a
     permission withdrawn in the office takes effect on the next tap.
  3. SESSIONS ARE SHORTER, AND REVOCABLE. A password change, a deactivation or
     a change of role signs every device out at once.
  4. WRITES ARE AUDITED, INCLUDING THE REFUSALS. A pattern of denials is the
     earliest sign anybody gets that an account has been taken.

The bearer token carries the school it belongs to — ``<school_id>.<token>`` —
so one credential names both the tenant and the session, and a token from one
school cannot be presented to another: the hash is only findable inside that
school's own schema.
"""
import functools
import inspect

from fastapi import APIRouter, Header, Request
from fastapi.responses import JSONResponse

from . import portals, ratelimit
from .billing import entitlements
from .school import (academics, admin, calendar as school_calendar, canteen,
                     communications, dashboards, db as sdb, exams, fees,
                     office,
                     finance, homework, payroll, security, session,
                     staff, stores, students, timetable, uploads)
from .school import media

from . import offload  # noqa: E402  (async routes run off the event loop)

router = offload.Router(prefix="/api/v1/school")


def _err(code, message, **extra):
    return JSONResponse(status_code=code, content={"ok": False, "error": message, **extra})


def _send(result):
    """A module's answer, as HTTP.

    The modules return ``{"ok": False, "status": 4xx, "error": …}`` rather than
    raising, because that is what the offline handlers do and keeping the shape
    means the two can be read side by side.
    """
    if isinstance(result, dict) and not result.get("ok"):
        return _err(result.get("status", 400), result.get("error", "That did not work."),
                    **{k: v for k, v in result.items() if k not in ("ok", "status", "error")})
    return result


def _split_token(authorization):
    """`<school_id>.<token>` → the school and the token."""
    if not authorization or not authorization.startswith("Bearer "):
        return None, None
    raw = authorization[7:]
    if "." not in raw:
        return None, None
    school_id, _, token = raw.partition(".")
    return school_id, token


class Denied(Exception):
    def __init__(self, response):
        self.response = response


def require(authorization, portal=None, module=None, action="view", store=None):
    """Resolve the caller, and refuse them if this is not theirs.

    The gate is the MODULE, and the module is the same one the desktop
    enforces on the same resolved permissions. The app is modules now, not
    portals: somebody holding Students at Manage is shown Students and the
    sheet inside it, and a portal check here would refuse the screen the
    module system just drew for them.

    ``portal`` remains for the one thing that is genuinely not a module —
    the system itself, which is the Super Admin's and nobody else's. Where
    both are given, the portal is checked first: it answers "is this person
    in this part of the school at all", and that decides whether a route may
    admit to existing.
    """
    school_id, token = _split_token(authorization)
    if not school_id or not token:
        raise Denied(_err(401, "Please sign in."))
    db = sdb.SchoolDb(school_id)
    try:
        actor = session.actor_for(db, token)
    except Exception:
        raise Denied(_err(401, "Please sign in."))
    if not actor:
        raise Denied(_err(401, "Please sign in."))

    # From here on, every write through this handle is journalled in this
    # person's name. The desktop does the same thing in ipc/_guard.js, at the
    # one place every channel passes through, for the same reason: attributing
    # at the write sites would be hundreds of opportunities to forget.
    db.actor_id = actor.get("user_id")

    if portal and not portals.has_portal(actor, portal):
        security.deny(db, actor, f"portal:{portal}", "Access denied.")
        raise Denied(_err(403, "Access denied."))
    if module and not security.can(actor, module, action):
        security.deny(db, actor, f"{module}:{action}",
                      f"You do not have permission to {action} {module}.")
        raise Denied(_err(403, f"Access denied. You do not have permission to {action} {module}."))

    # ── and then: is the SCHOOL entitled to this at all ──────────────────
    # Two different questions, asked in this order on purpose. Permission is
    # "may this person"; entitlement is "may this school". A head teacher with
    # every permission in the building still cannot open Payroll if the school
    # is on a plan that does not include it, and nobody at all can write to a
    # school whose subscription is suspended.
    #
    # It is checked HERE, in the one place every guarded route already passes
    # through, rather than at each route. A rule enforced in ninety places is a
    # rule that is missing from one of them.
    #
    # Without a store — the desktop host, and any caller that has not wired one
    # in — this does nothing at all, which is right: the offline system is not
    # a subscription and never was.
    if store is not None:
        entitlement = entitlements.for_school(store, school_id)
        refusal = entitlements.check(entitlement, module, action)
        if refusal:
            security.deny(db, actor, f"subscription:{module or portal or 'access'}",
                          refusal["message"])
            raise Denied(_err(
                402 if refusal["reason"] == "subscription" else 403,
                refusal["message"],
                subscription_required=refusal["reason"] == "subscription",
                upgrade_required=refusal["reason"] == "feature",
                subscription_status=entitlement.get("status"),
                read_only=bool(refusal.get("read_only"))))
    return db, actor


def guarded(portal=None, module=None, action="view"):
    """Wrap a handler so it is only reached by somebody entitled to it.

    The handler is written as ``(db, actor, …)`` — the school it is acting on
    and the person acting — and everything after that is FastAPI's to fill in.
    The signature handed to FastAPI is therefore the handler's own with those
    two removed and the Authorization header added, so a route declares only
    what a caller actually sends and cannot be tricked into accepting ``db``
    as a query parameter.
    """
    def wrap(fn):
        original = inspect.signature(fn)
        outer_params = [p for name, p in original.parameters.items()
                        if name not in ("db", "actor")]
        outer_params.append(inspect.Parameter(
            "authorization", inspect.Parameter.KEYWORD_ONLY,
            default=Header(None), annotation=str))

        # The subscription check needs the platform's store, and the store
        # belongs to the APP rather than to this module — the test suites build
        # several services in one process and a module-level one would hand the
        # second app the first app's schools. So the request is asked for it.
        #
        # Most handlers already declare `request` because they read a body;
        # only the ones that do not get an extra parameter, and only those have
        # it removed again before the handler is called. Adding a second
        # `request` to a handler that has one would be a duplicate-parameter
        # error at import time, which is at least loud, but this is simpler.
        borrows_request = "request" not in original.parameters
        if borrows_request:
            outer_params.append(inspect.Parameter(
                "request", inspect.Parameter.KEYWORD_ONLY, annotation=Request))

        @functools.wraps(fn)
        async def inner(*args, **kwargs):
            authorization = kwargs.pop("authorization", None)
            request = kwargs.pop("request") if borrows_request else kwargs.get("request")
            try:
                db, actor = require(authorization, portal, module, action,
                                    store=_store_of(request))
            except Denied as d:
                return d.response
            return _send(await fn(db, actor, *args, **kwargs))

        # functools.wraps sets __wrapped__, which inspect.signature follows —
        # so without this FastAPI would read the ORIGINAL signature and try to
        # inject `db` and `actor` from the query string.
        inner.__signature__ = original.replace(parameters=outer_params)
        del inner.__wrapped__
        return inner
    return wrap


async def _json(request: Request):
    try:
        return await request.json()
    except Exception:
        return {}


def _store_of(request):
    """The platform store this request's app is holding, or None.

    None is a real answer and not a failure: a deployment that has not been
    given a store — or a caller that reached a route some other way — is simply
    not billed, and the subscription gate does nothing. It must never be the
    reason a school cannot open its register.
    """
    try:
        return request.app.state.store
    except Exception:
        return None


# ══ sign in ═════════════════════════════════════════════════════════════════

@router.get("/schools")
async def schools():
    """Which schools this service holds. Public, and it has to be: a parent
    picks their school before they can sign in."""
    try:
        return {"ok": True, "online": True, "schools": sdb.provisioned()}
    except Exception:
        return {"ok": True, "online": True, "schools": []}


@router.get("/branding")
async def branding(school_id: str = ""):
    """One school's identity, before anybody signs in.

    Public, and it has to be: the first screen a parent or a teacher sees should
    be their own school — its crest, its name, its colours — not a generic page
    that could belong to anybody. Nothing here is a secret; it is what the
    school prints on its own letterhead.
    """
    school_id = str(school_id or "").strip()
    if not school_id:
        return _err(400, "school_id is required")
    try:
        db = sdb.SchoolDb(school_id)
        get = db.get_setting
    except Exception:
        return _err(404, "Unknown school")
    phone = get("school_phone_1", "")
    return {
        "ok": True,
        "school": {
            "name": get("school_name", "School"),
            "short_name": get("school_abbreviation", ""),
            "motto": get("school_motto", ""),
            "type": get("school_type", ""),
            "address": get("school_address", "") or get("school_location", ""),
            "digital_address": get("school_digital_address", ""),
            "website": get("school_website", ""),
        },
        "contact": {
            "phone": phone,
            "phone_alt": get("school_phone_2", ""),
            "email": get("school_email", ""),
            "whatsapp": get("school_whatsapp", "") or phone,
        },
        # The crest, if the school has set one. Offline this column holds a
        # path on the office PC and there is nothing here that can read it;
        # online it holds the picture. `as_data_uri` tells the two apart.
        "logo": media.as_data_uri(get("school_logo_path", "")),
        "currency": get("payment_currency", "GHS"),
        "theme": {k: get(k, "") for k in (
            "school_color_primary", "school_color_accent",
            "school_color_background", "school_color_foreground",
            "ui_font_family", "ui_font_size_base")},
    }


def _username_for_email(request, school_id, email):
    """The account an administrator's email signs in as at this school, from
    the platform's directory — the same one /api/v1/activate reads. None when
    the email is not an account here; the sign-in then fails as any wrong
    username does, without saying which part was wrong."""
    store = _store_of(request)
    if store is None:
        return None
    try:
        from .billing.repo import repo_for
        from .identity import norm_email
        row = repo_for(store).find_one(
            "platform_identities", {"email": norm_email(email), "school_id": school_id})
        return (row or {}).get("username") or None
    except Exception:
        return None


@router.post("/signin")
async def signin(request: Request):
    body = await _json(request)
    school_id = str(body.get("school_id") or "").strip()
    if not school_id:
        return _err(400, "Which school?")
    # Throttled by SOURCE as well as by account. The per-account limit lives in
    # session.sign_in and is the one that actually stops a slow guess; this one
    # stops somebody working through a school's whole user list from one place,
    # and it runs before the school is even looked up so a stranger cannot use
    # this route to find out which schools exist.
    if ratelimit.limited(request, "school-signin", body.get("username")):
        return _err(429, "Too many attempts. Try again shortly.")
    try:
        db = sdb.SchoolDb(school_id)
        if not db.exists():
            # The same answer as a wrong password. Probing school ids should
            # not tell an outsider which schools this service holds.
            return _err(401, "Those details did not match an account. Check and try again.")
    except ValueError:
        return _err(400, "Which school?")

    # The sign-in box says "username, phone or email", and the administrator
    # was enrolled with an email and given a username derived from it. The
    # email used to be matched against usernames only, so it never signed in.
    username = str(body.get("username") or "").strip()
    if "@" in username:
        username = _username_for_email(request, school_id, username) or username

    result = session.sign_in(db, username, body.get("password"),
                             device=body.get("device"),
                             platform=body.get("platform") or "online",
                             source=ratelimit.client_ip(request))
    if not result.get("ok"):
        return _err(result.get("status", 401), result["error"])

    actor = session.actor_for(db, result["token"])
    return {
        "ok": True,
        # The credential names the tenant as well as the session, so a token
        # from one school cannot be presented to another.
        "token": f'{school_id}.{result["token"]}',
        "expires_at": result["expires_at"],
        "user": result["user"], "designation": result["designation"],
        "must_change_password": result["must_change_password"],
        "portals": portals.portal_list_for(actor),
        "home_portal": portals.home_portal(actor),
        "permissions": actor["permissions"],
        "is_admin": actor["is_admin"], "is_super": actor["is_super"],
        "school": {"id": school_id, "name": db.get_setting("school_name", "School")},
        # Carried on the sign-in reply as well as on /me, so the first screen
        # after signing in already knows whether to show a trial countdown or a
        # "your subscription is suspended" banner.
        "entitlement": (entitlements.summary(entitlements.for_school(store, school_id))
                        if (store := _store_of(request)) else None),
    }


@router.get("/me")
async def me(request: Request, authorization: str = Header(None)):
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    # Deliberately NOT gated on the subscription — `require` is called without a
    # store above. A school whose subscription has lapsed still has to be able
    # to sign in and see why, and an app that cannot read /me cannot draw the
    # screen that says so or the button that fixes it.
    store = _store_of(request)
    return {
        "ok": True, "role": "staff", "mode": "online",
        "user": {"id": actor["user_id"], "username": actor["username"],
                 "full_name": actor["full_name"], "staff_id": actor["staff_id"]},
        "designation": actor["designation"],
        "is_admin": actor["is_admin"], "is_super": actor["is_super"],
        "must_change_password": actor["must_change_password"],
        "permissions": actor["permissions"],
        "portals": portals.portal_list_for(actor),
        "home_portal": portals.home_portal(actor),
        "school": {"id": db.school_id, "name": db.get_setting("school_name", "School")},
        # Which parts of the system this school actually runs. The desktop hides
        # the canteen outright for a school that does not have one, rather than
        # showing an empty module; the app reads the same switches from here so
        # the two draw the same school.
        "features": _features(db),
        # What this school's plan entitles it to, and what its subscription
        # currently allows. The app draws its banner and hides its unentitled
        # modules from this — and the backend refuses them anyway, which is
        # what makes hiding them a courtesy rather than the security.
        "entitlement": entitlements.summary(
            entitlements.for_school(store, db.school_id)) if store else None,
    }


def _features(db):
    keys = ["feature_canteen_enabled", "feature_notifications_enabled",
            "feature_leave_management_enabled", "feature_transport_enabled",
            "feature_ssnit_enabled", "feature_paye_enabled", "staff_clockin_enabled"]
    return {k: db.get_setting(k, "") for k in keys}


@router.post("/password")
async def change_password(request: Request, authorization: str = Header(None)):
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    body = await _json(request)
    result = session.change_own_password(
        db, actor, body.get("current_password") or body.get("currentPassword"),
        body.get("new_password") or body.get("newPassword"))
    if not result.get("ok"):
        return _err(result.get("status", 400), result["error"])
    # The new session is returned with the school on the front of it, like the
    # one sign-in hands out — the old ones have just been revoked.
    return {"ok": True, "token": f'{db.school_id}.{result["token"]}',
            "expires_at": result["expires_at"]}


@router.post("/signout")
async def signout(authorization: str = Header(None)):
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    session.revoke_token(db, actor["token_id"])
    return {"ok": True}


# ══ the school at a glance ══════════════════════════════════════════════════

@router.get("/overview")
async def overview(authorization: str = Header(None)):
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    return _send(admin.overview(db, actor))


@router.get("/classes")
async def classes(authorization: str = Header(None)):
    """The classes this account may see. `null` from the scope means all of
    them — a head teacher sees the school."""
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    from .school import scope as scope_lib
    # The OFFICE gets every class here. An accountant has no teaching
    # assignments, so the teaching filter answered "nothing" and every class
    # picker on a fees, canteen or payroll screen came back empty.
    visible = scope_lib.visible_class_ids(
        db, scope_lib.office_scope(actor["scope"], actor, security.can))
    rows = db.all("""SELECT id, name, short_code, level_category, level_order
                       FROM class_groups ORDER BY level_order, name""")
    if visible is not None:
        rows = [r for r in rows if r["id"] in visible]
    for r in rows:
        r["is_class_teacher"] = scope_lib.is_class_teacher_of(actor["scope"], r["id"])
    return {"ok": True, "classes": rows}


@router.get("/terms")
async def terms(authorization: str = Header(None)):
    try:
        db, _ = require(authorization)
    except Denied as d:
        return d.response
    return {"ok": True, "terms": db.all("""
      SELECT t.id, t.label, t.term_number, t.start_date, t.end_date, t.is_current,
             y.label AS year_label
        FROM terms t LEFT JOIN academic_years y ON y.id = t.academic_year_id
       ORDER BY t.id DESC""")}


# ══ pupils ══════════════════════════════════════════════════════════════════

@router.get("/students")
@guarded(module="students")
async def list_students(db, actor, classId: int = None, status: str = "Active",
                        gender: str = None, q: str = None):
    return students.listing(db, actor, classId, status, gender, q)


@router.get("/students/{student_id}")
@guarded(module="students")
async def get_student(db, actor, student_id: int):
    return students.get(db, actor, student_id)


@router.post("/students")
@guarded(module="students", action="create")
async def admit_student(db, actor, request: Request):
    return students.create(db, actor, await _json(request))


@router.post("/students/{student_id}")
@guarded(module="students", action="edit")
async def update_student(db, actor, student_id: int, request: Request):
    return students.update(db, actor, student_id, await _json(request))


@router.post("/students/{student_id}/status")
@guarded(module="students", action="edit")
async def student_status(db, actor, student_id: int, request: Request):
    body = await _json(request)
    return students.set_status(db, actor, student_id, body.get("status"), body.get("reason"))


@router.post("/students/{student_id}/events")
@guarded(module="students", action="create")
async def student_event(db, actor, student_id: int, request: Request):
    body = await _json(request)
    return students.add_event(db, actor, student_id, body.get("event_type"),
                              body.get("title"), body.get("description"), body.get("date"))


# ══ the register ════════════════════════════════════════════════════════════

@router.get("/attendance")
@guarded(module="academics")
async def attendance(db, actor, classId: int, date: str = None):
    return students.attendance_sheet(db, actor, classId, date)


@router.post("/attendance")
@guarded(module="academics", action="edit")
async def mark_attendance(db, actor, request: Request):
    body = await _json(request)
    return students.mark_attendance(db, actor, body.get("classId") or body.get("class_id"),
                                    body.get("date"), body.get("marks"))


@router.get("/attendance/history")
@guarded(module="academics")
async def attendance_history(db, actor, classId: int, days: int = 30):
    return students.attendance_history(db, actor, classId, days)


# ══ marks ═══════════════════════════════════════════════════════════════════

@router.get("/subjects")
@guarded(module="academics")
async def subjects(db, actor, classId: int):
    return academics.subjects_for_class(db, actor, classId)


@router.get("/scores")
@guarded(module="academics")
async def scores(db, actor, classId: int, subjectId: int, termId: int = None):
    return academics.score_sheet(db, actor, classId, subjectId, termId)


@router.post("/scores")
@guarded(module="academics", action="edit")
async def save_scores(db, actor, request: Request):
    body = await _json(request)
    return academics.save_marks(db, actor, body.get("subjectId") or body.get("subject_id"),
                                body.get("marks"), body.get("termId"))


@router.get("/assessments")
@guarded(module="academics")
async def assessments(db, actor, classId: int, subjectId: int, termId: int = None):
    return academics.assessment_sheet(db, actor, classId, subjectId, termId)


@router.post("/assessments")
@guarded(module="academics", action="edit")
async def save_assessments(db, actor, request: Request):
    body = await _json(request)
    return academics.save_assessments(db, actor, body.get("classId"), body.get("subjectId"),
                                      body.get("marks"), body.get("termId"))


@router.post("/assessments/column")
@guarded(module="academics", action="create")
async def add_column(db, actor, request: Request):
    body = await _json(request)
    return academics.add_assessment_column(db, actor, body.get("classId"), body.get("subjectId"),
                                           body.get("assessmentType") or body.get("assessment_type"),
                                           body.get("maxMarks") or body.get("max_marks"),
                                           body.get("termId"))


@router.get("/results")
@guarded(module="academics")
async def results(db, actor, classId: int, termId: int = None):
    return academics.broadsheet(db, actor, classId, termId)


@router.get("/results/student/{student_id}")
@guarded(module="academics")
async def student_result(db, actor, student_id: int, termId: int = None):
    return academics.student_report(db, actor, student_id, termId)


@router.post("/results/remarks")
@guarded(module="academics", action="edit")
async def save_remarks(db, actor, request: Request):
    body = await _json(request)
    return academics.save_remarks(db, actor, body.get("studentId") or body.get("student_id"),
                                  body.get("termId") or body.get("term_id"), body)


# ══ fees ════════════════════════════════════════════════════════════════════

@router.get("/fees/overview")
@guarded(module="fees")
async def fees_overview(db, actor):
    return fees.overview(db, actor)


@router.get("/fees/collections")
@guarded(module="fees")
async def fees_collections(db, actor, dateFrom: str = None, dateTo: str = None,
                           classId: int = None, method: str = None):
    return fees.collections(db, actor, dateFrom, dateTo, classId, method)


@router.post("/fees/collections")
@guarded(module="fees", action="create")
async def take_payment(db, actor, request: Request):
    return fees.record_payment(db, actor, await _json(request))


@router.post("/fees/collections/{payment_id}/reverse")
@guarded(module="fees", action="edit")
async def reverse_payment(db, actor, payment_id: int, request: Request):
    body = await _json(request)
    return fees.reverse_payment(db, actor, payment_id, body.get("reason"))


@router.get("/fees/students/{student_id}")
@guarded(module="fees")
async def fees_student(db, actor, student_id: int, termId: int = None):
    return fees.student_account(db, actor, student_id, termId)


@router.get("/fees/debtors")
@guarded(module="fees")
async def fees_debtors(db, actor, classId: int = None, minimum: float = None):
    return fees.debtors(db, actor, classId, minimum)


@router.get("/fees/templates")
@guarded(module="fees")
async def fee_templates(db, actor, billType: str = "school_fees"):
    return fees.templates(db, actor, billType)


# ── extra charges, and withdrawing a bill ───────────────────────────────────
# Both are elevated inside fees.py: raising what every family in a class is
# asked to pay, and removing a bill from every total in the school, are not the
# same question as "may this person take a payment".

@router.get("/fees/supplementary")
@guarded(module="fees")
async def supplementary_templates(db, actor, termId: int = None):
    return fees.supplementary_templates(db, actor, termId)


@router.post("/fees/supplementary")
@guarded(module="fees", action="edit")
async def apply_supplementary(db, actor, request: Request):
    return fees.apply_supplementary(db, actor, await _json(request))


@router.post("/fees/supplementary/remove")
@guarded(module="fees", action="edit")
async def remove_supplementary(db, actor, request: Request):
    return fees.remove_supplementary(db, actor, await _json(request))


@router.get("/fees/bills/voided")
@guarded(module="fees")
async def voided_bills(db, actor, termId: int = None, all: str = None):
    return fees.voided_bills(db, actor, termId, str(all or "") == "1")


@router.post("/fees/bills/{bill_id}/void")
@guarded(module="fees", action="edit")
async def void_bill(db, actor, bill_id: int, request: Request):
    return fees.void_bill(db, actor, bill_id, (await _json(request)).get("reason"))


@router.post("/fees/bills/{bill_id}/restore")
@guarded(module="fees", action="edit")
async def restore_bill(db, actor, bill_id: int):
    return fees.restore_bill(db, actor, bill_id)


@router.get("/fees/templates/{template_id}")
@guarded(module="fees")
async def fee_template(db, actor, template_id: int):
    return fees.template(db, actor, template_id)


@router.post("/fees/templates")
@guarded(module="fees", action="edit")
async def save_fee_template(db, actor, request: Request):
    return fees.save_template(db, actor, await _json(request))


@router.post("/fees/bills")
@guarded(module="fees", action="create")
async def raise_bills(db, actor, request: Request):
    body = await _json(request)
    if body.get("classId"):
        return fees.generate_bills_for_class(db, actor, body["classId"], body.get("termId"))
    return fees.generate_bill(db, actor, body.get("studentId"), body.get("termId"))


# ══ finance ═════════════════════════════════════════════════════════════════

@router.get("/finance/income")
@guarded(module="finance")
async def income(db, actor, dateFrom: str = None, dateTo: str = None, category: str = None):
    return finance.income(db, actor, dateFrom, dateTo, category)


@router.post("/finance/income")
@guarded(module="finance", action="create")
async def record_income(db, actor, request: Request):
    return finance.record_income(db, actor, await _json(request))


@router.get("/finance/expenses")
@guarded(module="finance")
async def expenses(db, actor, dateFrom: str = None, dateTo: str = None, category: str = None):
    return finance.expenses(db, actor, dateFrom, dateTo, category)


@router.post("/finance/expenses")
@guarded(module="finance", action="create")
async def record_expense(db, actor, request: Request):
    return finance.record_expense(db, actor, await _json(request))


@router.post("/finance/expenses/{expense_id}/approve")
@guarded(module="finance", action="edit")
async def approve_expense(db, actor, expense_id: int):
    return finance.approve_expense(db, actor, expense_id)


@router.get("/finance/statement")
@guarded(module="finance")
async def statement(db, actor, termId: int = None, dateFrom: str = None, dateTo: str = None):
    return finance.statement(db, actor, termId, dateFrom, dateTo)


@router.get("/finance/audit")
@guarded(module="finance")
async def finance_audit(db, actor, termId: int = None):
    return finance.audit_checks(db, actor, termId)


# ══ payroll ═════════════════════════════════════════════════════════════════

@router.get("/payroll")
@guarded(module="payroll")
async def payroll_month(db, actor, month: int = None, year: int = None):
    return payroll.month_sheet(db, actor, month, year)


@router.post("/payroll/run")
@guarded(module="payroll", action="edit")
async def run_payroll(db, actor, request: Request):
    body = await _json(request)
    return payroll.run_month(db, actor, body.get("month"), body.get("year"),
                             body.get("paymentDate") or body.get("payment_date"))


@router.post("/payroll/{salary_id}/paid")
@guarded(module="payroll", action="edit")
async def mark_salary_paid(db, actor, salary_id: int, request: Request):
    body = await _json(request)
    return payroll.mark_paid(db, actor, salary_id,
                             body.get("amount") or body.get("actualAmount"),
                             body.get("method"), body.get("reference"), body.get("date"))


@router.get("/payroll/{staff_id}/payslip")
@guarded(module="payroll")
async def get_payslip(db, actor, staff_id: int, month: int = None, year: int = None):
    return payroll.payslip(db, actor, staff_id, month, year)


@router.get("/payroll/{staff_id}/ytd")
@guarded(module="payroll")
async def payroll_ytd(db, actor, staff_id: int, year: int = None):
    return payroll.ytd(db, actor, staff_id, year)


@router.get("/payroll/schedule/{kind}")
@guarded(module="payroll")
async def statutory(db, actor, kind: str, month: int = None, year: int = None):
    if kind not in ("ssnit", "paye"):
        return {"ok": False, "status": 404, "error": "No such schedule."}
    return payroll.statutory_schedule(db, actor, kind, month, year)


# ══ staff ═══════════════════════════════════════════════════════════════════

@router.get("/staff")
@guarded(module="staff")
async def list_staff(db, actor, status: str = "Active"):
    return staff.listing(db, actor, status)


@router.get("/staff/{staff_id}")
@guarded(module="staff")
async def get_staff(db, actor, staff_id: int):
    return staff.get(db, actor, staff_id)


@router.post("/staff")
@guarded(module="staff", action="create")
async def save_staff(db, actor, request: Request):
    return staff.save(db, actor, await _json(request))


@router.post("/staff/{staff_id}/assignments")
@guarded(module="staff", action="edit")
async def set_assignments(db, actor, staff_id: int, request: Request):
    body = await _json(request)
    return staff.set_assignments(db, actor, staff_id, body.get("assignments"))


@router.get("/staff-register")
@guarded(module="staff")
async def staff_register(db, actor, date: str = None):
    return staff.register(db, actor, date)


@router.get("/leave")
@guarded(module="staff")
async def leave_list(db, actor, status: str = "pending"):
    return staff.leave_list(db, actor, status)


@router.post("/leave/{request_id}/decision")
@guarded(module="staff", action="edit")
async def decide_leave(db, actor, request_id: int, request: Request):
    body = await _json(request)
    return staff.decide_leave(db, actor, request_id, body.get("decision"), body.get("notes"))


@router.get("/lesson-notes")
@guarded(module="academics")
async def lesson_notes(db, actor, status: str = None, classId: int = None, mine: bool = False):
    return staff.lesson_notes(db, actor, status, classId, mine)


@router.get("/lesson-notes/{note_id}")
@guarded(module="academics")
async def lesson_note(db, actor, note_id: int):
    return staff.get_lesson_note(db, actor, note_id)


@router.post("/lesson-notes/{note_id}/decision")
@guarded(module="academics", action="edit")
async def decide_note(db, actor, note_id: int, request: Request):
    body = await _json(request)
    return staff.decide_lesson_note(db, actor, note_id, body.get("decision"), body.get("comments"))


# ── your own record. No permission is checked, and none should be. ──────────

@router.get("/my/employment")
async def my_employment(year: int = None, authorization: str = Header(None)):
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    return _send(staff.me(db, actor, year))


@router.post("/my/clock")
async def my_clock(request: Request, authorization: str = Header(None)):
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    body = await _json(request)
    return _send(staff.clock(db, actor, body.get("direction") or "in"))


@router.post("/my/leave")
async def my_leave(request: Request, authorization: str = Header(None)):
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    return _send(staff.request_leave(db, actor, await _json(request)))


@router.post("/my/lesson-notes")
async def my_lesson_note(request: Request, authorization: str = Header(None)):
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    return _send(staff.save_lesson_note(db, actor, await _json(request)))


# ══ canteen ═════════════════════════════════════════════════════════════════

@router.get("/canteen/student/{student_id}")
@guarded(module="canteen")
async def canteen_student(db, actor, student_id: int, termId: int = None):
    return canteen.student_status(db, actor, student_id, termId)


@router.post("/canteen/collect")
@guarded(module="canteen", action="create")
async def canteen_collect(db, actor, request: Request):
    body = await _json(request)
    return canteen.collect(db, actor, body.get("student_id") or body.get("studentId"),
                           body.get("amount"), body.get("payment_method") or body.get("method"),
                           body.get("notes"), body.get("date"))


@router.get("/canteen/class")
@guarded(module="canteen")
async def canteen_class(db, actor, classId: int, date: str = None):
    return canteen.class_sheet(db, actor, classId, date)


@router.post("/canteen/quick-pay")
@guarded(module="canteen", action="create")
async def canteen_quick_pay(db, actor, request: Request):
    body = await _json(request)
    return canteen.quick_pay(db, actor, body.get("classId"), body.get("studentIds"),
                             body.get("date"), body.get("paymentMethod"))


@router.post("/canteen/exempt")
@guarded(module="canteen", action="edit")
async def canteen_exempt(db, actor, request: Request):
    body = await _json(request)
    return canteen.exempt(db, actor, body.get("classId"), body.get("studentIds"),
                          body.get("date"), body.get("reason"))


@router.get("/canteen/debtors")
@guarded(module="canteen")
async def canteen_debtors(db, actor, termId: int = None):
    return canteen.debtors(db, actor, termId)


# ══ administration ══════════════════════════════════════════════════════════

@router.get("/admin/academics")
@guarded(module="academics")
async def admin_academics(db, actor, termId: int = None):
    return admin.academic_overview(db, actor, termId)


# ══ the system — the Super Admin alone ══════════════════════════════════════
#
# Every route below is additionally gated on the designation itself, not on a
# `settings` tick somebody could be granted by mistake.

def _system(authorization):
    db, actor = require(authorization, portal="system")
    if not security.is_super_admin(actor):
        security.deny(db, actor, "system", "Access denied.")
        raise Denied(_err(403, "Access denied."))
    return db, actor


@router.get("/system/overview")
async def system_overview(authorization: str = Header(None)):
    try:
        db, actor = _system(authorization)
    except Denied as d:
        return d.response
    return _send(admin.system_overview(db, actor))


@router.get("/system/users")
async def system_users(authorization: str = Header(None)):
    try:
        db, actor = _system(authorization)
    except Denied as d:
        return d.response
    return _send(admin.users(db, actor))


@router.post("/system/users")
async def system_create_user(request: Request, authorization: str = Header(None)):
    try:
        db, actor = _system(authorization)
    except Denied as d:
        return d.response
    return _send(admin.create_user(db, actor, await _json(request)))


@router.post("/system/users/{user_id}/status")
async def system_user_status(user_id: int, request: Request, authorization: str = Header(None)):
    try:
        db, actor = _system(authorization)
    except Denied as d:
        return d.response
    body = await _json(request)
    return _send(admin.set_user_status(db, actor, user_id, bool(body.get("active"))))


@router.post("/system/users/{user_id}/role")
async def system_user_role(user_id: int, request: Request, authorization: str = Header(None)):
    try:
        db, actor = _system(authorization)
    except Denied as d:
        return d.response
    body = await _json(request)
    return _send(admin.set_user_role(db, actor, user_id,
                                     body.get("designationId") or body.get("designation_id")))


@router.post("/system/users/{user_id}/password")
async def system_user_password(user_id: int, request: Request, authorization: str = Header(None)):
    try:
        db, actor = _system(authorization)
    except Denied as d:
        return d.response
    body = await _json(request)
    return _send(admin.reset_user_password(db, actor, user_id,
                                           body.get("password") or body.get("newPassword")))


@router.get("/system/access")
async def system_access(authorization: str = Header(None)):
    try:
        db, actor = _system(authorization)
    except Denied as d:
        return d.response
    return _send(admin.access_matrix(db, actor))


@router.post("/system/access")
async def system_set_access(request: Request, authorization: str = Header(None)):
    try:
        db, actor = _system(authorization)
    except Denied as d:
        return d.response
    body = await _json(request)
    return _send(admin.set_access(db, actor,
                                  body.get("designationId") or body.get("designation_id"),
                                  body.get("levels")))


@router.get("/system/audit")
async def system_audit(severity: str = None, entity: str = None, action: str = None,
                       userId: int = None, limit: int = 100,
                       authorization: str = Header(None)):
    try:
        db, actor = _system(authorization)
    except Denied as d:
        return d.response
    return _send(admin.audit_trail(db, actor, severity, entity, action, userId, limit))


@router.get("/system/settings")
async def system_settings(authorization: str = Header(None)):
    try:
        db, actor = _system(authorization)
    except Denied as d:
        return d.response
    return _send(admin.settings(db, actor))


@router.post("/system/settings")
async def system_save_settings(request: Request, authorization: str = Header(None)):
    try:
        db, actor = _system(authorization)
    except Denied as d:
        return d.response
    body = await _json(request)
    return _send(admin.save_settings(db, actor, body.get("settings") or body))


# ══ staff activities, budgets and the cashbook ══════════════════════════════

@router.get("/activities")
async def staff_activities(authorization: str = Header(None), staffId: int = None,
                           dateFrom: str = None, dateTo: str = None):
    """Deliberately not module-guarded: a person may always read and file their
    OWN activities, and app/school/office.py narrows the query to them when the
    account has no staff module. Reading a colleague's is what needs the module."""
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    return _send(office.activities(db, actor, staffId, dateFrom, dateTo))


@router.post("/activities")
async def save_activity(request: Request, authorization: str = Header(None)):
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    return _send(office.save_activity(db, actor, await _json(request)))


@router.post("/activities/{activity_id}/acknowledge")
@guarded(module="staff", action="edit")
async def acknowledge_activity(db, actor, activity_id: int):
    return office.acknowledge_activity(db, actor, activity_id)


@router.post("/activities/{activity_id}/delete")
async def delete_activity(activity_id: int, authorization: str = Header(None)):
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    return _send(office.delete_activity(db, actor, activity_id))


@router.get("/budgets")
@guarded(module="finance")
async def budgets(db, actor, id: int = None):
    return office.budgets(db, actor, id)


@router.post("/budgets")
@guarded(module="finance", action="edit")
async def save_budget(db, actor, request: Request):
    return office.save_budget(db, actor, await _json(request))


@router.post("/budgets/{budget_id}/delete")
@guarded(module="finance", action="delete")
async def delete_budget(db, actor, budget_id: int):
    return office.delete_budget(db, actor, budget_id)


@router.get("/finance/cashbook")
@guarded(module="finance")
async def cashbook(db, actor, dateFrom: str = None, dateTo: str = None):
    return office.cashbook(db, actor, dateFrom, dateTo)


# ══ examinations ════════════════════════════════════════════════════════════
#
# Papers, their sections, and the question bank. A teacher writes an
# end-of-term paper on a Sunday evening, not at the one PC in the office on a
# Friday afternoon; and a question bank that can only be reached from that PC
# is a resource the school builds and cannot use.

@router.get("/exams/papers")
@guarded(module="academics")
async def exam_papers(db, actor, classId: int = None, subjectId: int = None,
                      termId: int = None, status: str = None):
    return exams.list_papers(db, actor, classId, subjectId, termId, status)


@router.get("/exams/papers/{paper_id}")
@guarded(module="academics")
async def exam_paper(db, actor, paper_id: int):
    return exams.get_paper(db, actor, paper_id)


@router.post("/exams/papers")
@guarded(module="academics", action="create")
async def save_exam_paper(db, actor, request: Request):
    return exams.save_paper(db, actor, await _json(request))


@router.post("/exams/papers/{paper_id}/delete")
@guarded(module="academics", action="delete")
async def delete_exam_paper(db, actor, paper_id: int):
    return exams.delete_paper(db, actor, paper_id)


@router.post("/exams/sections")
@guarded(module="academics", action="create")
async def save_exam_section(db, actor, request: Request):
    return exams.save_section(db, actor, await _json(request))


@router.post("/exams/sections/{section_id}/delete")
@guarded(module="academics", action="delete")
async def delete_exam_section(db, actor, section_id: int):
    return exams.delete_section(db, actor, section_id)


@router.get("/exams/questions")
@guarded(module="academics")
async def exam_questions(db, actor, paperId: int = None, classId: int = None,
                         subjectId: int = None, questionType: str = None,
                         difficulty: str = None, inBank: int = None, search: str = None):
    return exams.list_questions(db, actor, paperId, classId, subjectId,
                                questionType, difficulty, inBank, search)


@router.post("/exams/questions")
@guarded(module="academics", action="create")
async def save_exam_question(db, actor, request: Request):
    return exams.save_question(db, actor, await _json(request))


@router.post("/exams/questions/{question_id}/delete")
@guarded(module="academics", action="delete")
async def delete_exam_question(db, actor, question_id: int):
    return exams.delete_question(db, actor, question_id)


@router.post("/exams/papers/{paper_id}/from-bank")
@guarded(module="academics", action="create")
async def copy_from_bank(db, actor, paper_id: int, request: Request):
    body = await _json(request)
    return exams.copy_from_bank(db, actor, paper_id, body.get("sectionId"),
                                body.get("questionIds") or [])


# ══ the timetable ═══════════════════════════════════════════════════════════

@router.get("/timetable/periods")
@guarded(module="academics")
async def timetable_periods(db, actor):
    return {"ok": True, "periods": timetable.periods(db)}


@router.post("/timetable/periods")
@guarded(module="academics", action="edit")
async def save_period(db, actor, request: Request):
    """The bell schedule.

    The editor sends the whole list — that is how the screen holds it, and how
    the desktop writes it. One period at a time is still accepted, because the
    route always documented that shape.
    """
    body = await _json(request)
    if isinstance(body.get("periods"), list):
        return timetable.save_periods(db, actor, body["periods"])
    return timetable.save_period(db, actor, body)


@router.get("/timetable/class")
@guarded(module="academics")
async def timetable_class(db, actor, classId: int):
    return timetable.class_week(db, actor, classId)


@router.post("/timetable/class")
@guarded(module="academics", action="edit")
async def save_timetable(db, actor, request: Request):
    body = await _json(request)
    return timetable.save_class_week(db, actor, body.get("classId"), body.get("entries"))


@router.get("/timetable/mine")
async def timetable_mine(authorization: str = Header(None)):
    try:
        db, actor = require(authorization)
    except Denied as d:
        return d.response
    return _send(timetable.mine(db, actor))


# ══ homework ════════════════════════════════════════════════════════════════

@router.get("/homework")
@guarded(module="academics")
async def homework_list(db, actor, classId: int, all: bool = False):
    return homework.for_class(db, actor, classId, all)


@router.post("/homework")
@guarded(module="academics", action="edit")
async def set_homework(db, actor, request: Request):
    return homework.set_homework(db, actor, await _json(request))


@router.get("/homework/{homework_id}")
@guarded(module="academics")
async def homework_sheet(db, actor, homework_id: int):
    return homework.sheet(db, actor, homework_id)


@router.post("/homework/{homework_id}/marks")
@guarded(module="academics", action="edit")
async def mark_homework(db, actor, homework_id: int, request: Request):
    body = await _json(request)
    return homework.mark(db, actor, homework_id, body.get("entries"))


# ══ talking to parents ══════════════════════════════════════════════════════

@router.get("/messages")
@guarded(module="notifications")
async def messages(db, actor, unread: bool = False):
    return communications.threads(db, actor, unread)


@router.get("/messages/{thread_id}")
@guarded(module="notifications")
async def message_thread(db, actor, thread_id: str):
    return communications.thread(db, actor, thread_id)


@router.post("/messages")
@guarded(module="notifications", action="create")
async def send_message(db, actor, request: Request):
    body = await _json(request)
    return communications.reply(db, actor, body.get("threadId") or body.get("thread_id"),
                                body.get("body"), body.get("studentId") or body.get("student_id"),
                                body.get("parentId") or body.get("parent_id"), body.get("subject"))


@router.get("/announcements")
@guarded(module="notifications")
async def announcements(db, actor, all: bool = False):
    return communications.announcements(db, actor, not all)


@router.post("/announcements")
@guarded(module="notifications", action="edit")
async def post_announcement(db, actor, request: Request):
    return communications.post_announcement(db, actor, await _json(request))


@router.post("/announcements/{announcement_id}/withdraw")
@guarded(module="notifications", action="edit")
async def withdraw_announcement(db, actor, announcement_id: int):
    return communications.withdraw_announcement(db, actor, announcement_id)


@router.get("/notifications")
@guarded(module="notifications")
async def notification_log(db, actor, limit: int = 200):
    return communications.notification_log(db, actor, limit)


@router.post("/notifications")
@guarded(module="notifications", action="create")
async def queue_notifications(db, actor, request: Request):
    return communications.queue_message(db, actor, await _json(request))


# ══ inventory, transport and books ══════════════════════════════════════════

@router.get("/inventory")
@guarded(module="finance")
async def inventory(db, actor, category: str = None, lowStock: bool = False):
    return stores.items(db, actor, category, lowStock)


@router.post("/inventory")
@guarded(module="finance", action="edit")
async def save_inventory_item(db, actor, request: Request):
    return stores.save_item(db, actor, await _json(request))


@router.post("/inventory/movement")
@guarded(module="finance", action="create")
async def move_stock(db, actor, request: Request):
    return stores.move_stock(db, actor, await _json(request))


@router.get("/inventory/movements")
@guarded(module="finance")
async def stock_movements(db, actor, itemId: int = None, limit: int = 200):
    return stores.movements(db, actor, itemId, limit)


@router.get("/transport")
@guarded(module="finance")
async def transport_routes(db, actor):
    return stores.routes(db, actor)


@router.get("/transport/{route_id}")
@guarded(module="finance")
async def transport_route(db, actor, route_id: int):
    return stores.route(db, actor, route_id)


@router.post("/transport")
@guarded(module="finance", action="edit")
async def save_transport_route(db, actor, request: Request):
    return stores.save_route(db, actor, await _json(request))


@router.post("/transport/riders")
@guarded(module="finance", action="edit")
async def assign_rider(db, actor, request: Request):
    body = await _json(request)
    return stores.assign_rider(db, actor, body.get("studentId") or body.get("student_id"),
                               body.get("routeId") or body.get("route_id"),
                               body.get("stopId"), body.get("direction"),
                               body.get("feeOverride"))


@router.post("/transport/payment")
@guarded(module="fees", action="create")
async def transport_payment(db, actor, request: Request):
    body = await _json(request)
    return stores.transport_payment(db, actor, body.get("studentId") or body.get("student_id"),
                                    body.get("amount"), body.get("routeId"),
                                    body.get("method"), body.get("notes"))


@router.get("/books/{student_id}")
@guarded(module="fees")
async def books_account(db, actor, student_id: int, yearId: int = None):
    return stores.books_account(db, actor, student_id, yearId)


@router.post("/books/{student_id}")
@guarded(module="fees", action="edit")
async def save_books(db, actor, student_id: int, request: Request):
    body = await _json(request)
    return stores.save_books(db, actor, student_id, body.get("items"), body.get("yearId"))


@router.post("/books/{student_id}/payment")
@guarded(module="fees", action="create")
async def books_payment(db, actor, student_id: int, request: Request):
    body = await _json(request)
    return stores.books_payment(db, actor, student_id, body.get("amount"),
                                body.get("method"), body.get("reference"), body.get("notes"))


@router.get("/discounts")
@guarded(module="fees")
async def discounts(db, actor, studentId: int = None):
    return stores.discounts(db, actor, studentId)


@router.post("/discounts")
@guarded(module="fees", action="edit")
async def grant_discount(db, actor, request: Request):
    return stores.grant_discount(db, actor, await _json(request))


# ══ money taken online ═════════════════════════════════════════════════════
#
# Four routes stood here — list, acknowledge, reject, verify — reconciling the
# payment intents a PARENT started through the portal. Nothing creates an
# intent in the cloud any more, so they could only ever have listed nothing,
# and they called a module that went with the portal, which would have made
# that nothing a 500.
#
# The feature itself is not gone. A school taking mobile money at its own
# counter is the DESKTOP's Mobile Payments tab, against the desktop's own
# intents, and it is untouched and still covered by test/payment_desk.js.

# ══ the dashboards ══════════════════════════════════════════════════════════
#
# The eight readings the installed application shows above each module, and the
# eight the school's own server serves to a browser on its network. Without
# them the online app assembled its dashboards out of whatever the general
# endpoints happened to return — four counts where the desktop shows five metric
# cards, a progress bar where it draws a collection donut, and no chart of
# income against expenditure at all. Same query, same field names, same
# arithmetic: see app/school/dashboards.py.
#
# Each is a GET behind the module's own `view` permission, checked inside the
# module rather than by the decorator, because `dashboard` is a module in its
# own right and the other seven are not the module the route is named after by
# accident — they are the module whose figures it discloses.

@router.get("/dash/main")
@guarded()
async def dash_main(db, actor, termId: int = None):
    return dashboards.main(db, actor, termId)


@router.get("/dash/students")
@guarded()
async def dash_students(db, actor):
    return dashboards.students(db, actor)


@router.get("/dash/academics")
@guarded()
async def dash_academics(db, actor, termId: int = None):
    return dashboards.academics(db, actor, termId)


@router.get("/dash/fees")
@guarded()
async def dash_fees(db, actor, termId: int = None):
    return dashboards.fees(db, actor, termId)


@router.get("/dash/canteen")
@guarded()
async def dash_canteen(db, actor, termId: int = None):
    return dashboards.canteen(db, actor, termId)


@router.get("/dash/staff")
@guarded()
async def dash_staff(db, actor):
    return dashboards.staff(db, actor)


@router.get("/dash/payroll")
@guarded()
async def dash_payroll(db, actor, month: int = None, year: int = None):
    return dashboards.payroll(db, actor, month, year)


@router.get("/dash/finance")
@guarded()
async def dash_finance(db, actor, termId: int = None):
    return dashboards.finance(db, actor, termId)


# ══ the pickers the office needs ════════════════════════════════════════════

@router.get("/office/classes")
@guarded()
async def office_classes(db, actor):
    return office.classes(db, actor)


@router.get("/office/students")
@guarded()
async def office_students(db, actor, status: str = "Active",
                          classId: int = None, q: str = None):
    return office.students(db, actor, status, classId, q)


@router.get("/office/staff")
@guarded()
async def office_staff(db, actor, status: str = "Active"):
    return office.staff_list(db, actor, status)


# ══ payroll: the month, before anybody commits to it ════════════════════════

@router.get("/payroll/preview")
@guarded(module="payroll")
async def payroll_preview(db, actor, month: int = None, year: int = None):
    return payroll.preview_month(db, actor, month, year)


@router.get("/payroll/{staff_id}/year")
@guarded()
async def payroll_year(db, actor, staff_id: int, year: int = None):
    """A year of pay, month by month — for a loan application or a tax query.

    A person may always read their OWN year, whatever their modules say, which
    is the rule the payslip route already follows.
    """
    own = actor.get("staff_id") is not None and int(actor["staff_id"]) == int(staff_id)
    if not own and not security.can(actor, "payroll", "view"):
        return _err(403, "Access denied.")
    out = payroll.ytd(db, actor, staff_id, year)
    if isinstance(out, dict) and out.get("ok"):
        out["staff_id"] = int(staff_id)
        months = out.get("months") or []
        out["totals"]["other_deductions"] = round(
            sum(float(m.get("other_deductions") or 0) for m in months), 2)
        out["totals"]["actual"] = out["totals"].get("paid", 0)
        out["totals"]["paid_months"] = sum(1 for m in months if m.get("is_paid"))
    return out


# ══ the school calendar ═════════════════════════════════════════════════════
#
# Which days are school days. Every canteen arrears figure counts against it,
# and it could only be set at the office PC — so a school could read the
# consequences of its calendar online and not fix them.

@router.get("/calendar")
@guarded()
async def calendar_days(db, actor, termId: int = None):
    return school_calendar.listing(db, actor, termId)


@router.post("/calendar/day")
@guarded()
async def calendar_set_day(db, actor, request: Request):
    body = await _json(request)
    return school_calendar.set_day(db, actor, body.get("date"),
                                   body.get("dayType") or "school_day",
                                   body.get("label"), body.get("termId"))


@router.post("/calendar/term")
@guarded()
async def calendar_set_term(db, actor, request: Request):
    body = await _json(request)
    return school_calendar.set_term(db, actor, body.get("termId"),
                                    body.get("startDate"), body.get("endDate"),
                                    body.get("excludeWeekends") is not False,
                                    body.get("holidays"))


# ══ staff training ══════════════════════════════════════════════════════════

@router.get("/staff/{staff_id}/training")
@guarded()
async def staff_training(db, actor, staff_id: int):
    return staff.training(db, actor, staff_id)


@router.post("/staff/{staff_id}/training")
@guarded(module="staff", action="edit")
async def save_staff_training(db, actor, staff_id: int, request: Request):
    return staff.save_training(db, actor, staff_id, await _json(request))


@router.post("/staff/training/{training_id}/delete")
@guarded(module="staff", action="edit")
async def delete_staff_training(db, actor, training_id: int):
    return staff.delete_training(db, actor, training_id)


# ══ what is waiting to be decided ═══════════════════════════════════════════

@router.get("/admin/approvals")
@guarded()
async def admin_approvals(db, actor):
    return admin.approvals(db, actor)


# ══ attaching a picture ═════════════════════════════════════════════════════
#
# A photograph taken at admission used to wait on somebody carrying a cable to
# the office PC, because the file dialog was the only way in and the file had
# to land on that machine's disk. See app/school/media.py for where the bytes
# go on a service that has no disk worth writing to.

@router.post("/students/{student_id}/photo")
@guarded()
async def upload_student_photo(db, actor, student_id: int, request: Request):
    body = await _json(request)
    return uploads.student_photo(db, actor, student_id, body.get("file") or body.get("photo"))


@router.post("/staff/{staff_id}/photo")
@guarded()
async def upload_staff_photo(db, actor, staff_id: int, request: Request):
    body = await _json(request)
    return uploads.staff_photo(db, actor, staff_id, body.get("file") or body.get("photo"))


@router.get("/staff/{staff_id}/documents")
@guarded()
async def staff_documents(db, actor, staff_id: int):
    return uploads.documents(db, actor, staff_id)


@router.post("/staff/{staff_id}/documents")
@guarded()
async def upload_staff_document(db, actor, staff_id: int, request: Request):
    return uploads.save_document(db, actor, staff_id, await _json(request))


@router.post("/staff/documents/{doc_id}/delete")
@guarded()
async def delete_staff_document(db, actor, doc_id: int):
    return uploads.delete_document(db, actor, doc_id)


@router.post("/settings/logo")
@guarded()
async def upload_logo(db, actor, request: Request):
    body = await _json(request)
    return uploads.logo(db, actor, body.get("file") or body.get("logo"))


@router.post("/settings/signature")
@guarded()
async def upload_signature(db, actor, request: Request):
    body = await _json(request)
    return uploads.signature(db, actor, body.get("role"),
                             body.get("file") or body.get("signature"), body.get("name"))
