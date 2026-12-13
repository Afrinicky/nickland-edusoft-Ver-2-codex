"""Enrol a school AND its administrator — the whole of what the console does.

  DATABASE_URL="postgres://…?sslmode=require" \
  PORTAL_BASE_DOMAIN="edusoft.gh" \
  python scripts/enrol_school.py "Ave Maria School" "Kofi Mensah" kofi@school.gh

── Why this exists beside create_school.py ─────────────────────────────────

`create_school.py` writes the row in `schools` and the school's own Postgres
schema. That is everything the SYNC needs — a desktop authenticates with the
school id and sync key and starts pushing.

It is not everything a DESKTOP needs. An installation activates against
`/api/v1/activate`, which signs in a **platform identity** — an administrator
email and password in `platform_identities` — and hands back that machine's
own device token and a signed licence lease. Only `identity.register` creates
such an identity, and until this script the console was the only thing that
called it. So a deployment built without the console (SURFACES=app in the
Dockerfile, which is the default) could enrol a school that could sync and
could never activate an installation — and an installation that cannot
activate goes read-only thirty days after the licence code first ran on its
database (ACTIVATION_DAYS in electron/licence/index.js).

That is the same shape of bug the comment at the top of `create_school.py`
describes: half the job done, and nothing saying so.

── What it does, in one act ────────────────────────────────────────────────

`identity.register` with `actor="operator"`, which is the console's own path
for an operator enrolling a school on its behalf — not a second
implementation of it. One call provisions the school, creates its
administrator, remembers the platform identity, and starts the subscription or
its trial. It prints:

    the school id and its sync key          for Settings -> Cloud Sync
    the administrator's username and
      temporary password                    for /api/v1/activate, and for
                                            signing in to the web app

**The sync key and the temporary password are shown once.** Only their hashes
are stored. A lost sync key is reissued, never recovered; a lost password is
reset. Left blank, the password is generated from the CSPRNG rather than
chosen on somebody else's behalf, and the administrator is required to replace
it at first sign-in.

DATABASE_URL is required. Against the in-memory store every school, account
and key stops existing when this process does, so that is refused unless
ALLOW_MEMORY_STORE=1 says it is deliberate.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app import billing, identity, platform_api  # noqa: E402
from app.store import create_store               # noqa: E402

parser = argparse.ArgumentParser(
    description="Enrol a school and its administrator.",
    epilog="The sync key and the temporary password are shown once and are not recoverable.")
parser.add_argument("school", help='the school\'s name, e.g. "Ave Maria School"')
parser.add_argument("administrator", help='the administrator\'s full name, e.g. "Kofi Mensah"')
parser.add_argument("email", help="the administrator's email address — what the desktop activates with")
parser.add_argument("--username", default=None,
                    help="3-32 of a-z, 0-9, dot, dash, underscore. Derived from the email if omitted.")
parser.add_argument("--password", default=None,
                    help="omit this, and one is generated and shown once — which is the point: "
                         "a password an operator chose is a password two parties know.")
parser.add_argument("--plan", default=None, help="plan id; the platform default if omitted")
args = parser.parse_args()

# create_store() refuses to fall back to memory and says why at length. Caught
# so that a missing DATABASE_URL — the commonest way to run this wrongly — is
# that sentence rather than a traceback with it buried in the last line.
try:
    store = create_store()
except RuntimeError as err:
    sys.exit(str(err))

# The plans, the features and the grid between them. `create_app` does this on
# every boot and `identity.register` depends on it: a store with no plans
# refuses the registration with "Choose a plan.", which is true and completely
# unhelpful when the caller never mentioned one. Idempotent, so running this
# against a service that has already booted changes nothing.
store._billing_seeded = billing.bootstrap(store)

data = {"school_name": args.school, "full_name": args.administrator, "email": args.email}
if args.username:
    data["username"] = args.username
if args.password:
    data["password"] = args.password
if args.plan:
    data["plan_id"] = args.plan

# actor="operator": anything other than "public" is somebody acting on the
# school's behalf, which is what makes the generated password and
# must_change_password the right default. See identity.register.
res = identity.register(store, data, actor="operator")

if not res.get("ok"):
    print("Could not enrol the school:", file=sys.stderr)
    print("  " + str(res.get("error")), file=sys.stderr)
    sys.exit(1)

admin = res.get("administrator") or {}
print("School enrolled:")
print("  name:            ", res["school"]["name"])
print("  school_id:       ", res["school_id"])
print("  sync key:        ", res.get("sync_key"))
print()
print("Administrator:")
print("  username:        ", admin.get("username"))
print("  email:           ", admin.get("email"))
if admin.get("temporary_password"):
    print("  password:        ", admin["temporary_password"], "  (shown once)")
    if admin.get("must_change_password"):
        print("                     must be changed at first sign-in")
else:
    print("  password:         the one you passed with --password")

for host in platform_api.portal_hosts(res["school_id"]) or []:
    print("\n  portal:          ", host)
if not platform_api.portal_base_domains():
    print("\n  portal:           none — set PORTAL_BASE_DOMAIN to give the school an")
    print("                     address of its own. Without one the app shows the")
    print("                     school picker, which is a real state and not an error.")

if res.get("trial"):
    print("  trial ends:      ", res.get("trial_ends_at") or "(see the subscription)")

print("""
Next, on the school's computer:

  Settings -> Cloud Sync -> Connection
      Portal URL      this service's address
      School ID       the school_id above
      School API key  the sync key above
  then Save, and Test connection.

  Settings -> Cloud Sync -> This computer
      the administrator email and password above. This takes a seat, and
      returns this machine's own device token and a signed licence lease —
      which is what stops the installation going read-only.

Neither the sync key nor the password can be read back. Keep them somewhere
before you close this window.""")

if store.kind == "memory":
    print("\n(NOTE: memory store — none of the above persists.)")
