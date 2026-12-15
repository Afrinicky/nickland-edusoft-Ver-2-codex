"""Move the end of a school's trial — the console's "extend trial", from a terminal.

  DATABASE_URL="postgres://…?sslmode=require" \
  python scripts/extend_trial.py ave-maria-school-acherensua 2027-04-02

The school stays on its trial, on the same plan, until the date given; the
billing run then moves it on exactly as it would have at the old date. Only a
school that is on a trial can be extended. Written to the subscription's own
event log and to the platform audit trail, like every subscription change.

Use the DIRECT Neon connection string, as for enrol_school.py.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.billing import entitlements, subscriptions as subs  # noqa: E402
from app.billing.repo import repo_for                         # noqa: E402
from app.store import create_store                            # noqa: E402

parser = argparse.ArgumentParser(description="Extend a school's trial to a date.")
parser.add_argument("school_id", help="e.g. ave-maria-school-acherensua")
parser.add_argument("until", help="the new last day of the trial, YYYY-MM-DD")
parser.add_argument("--reason", default="", help="kept in the audit trail")
args = parser.parse_args()

try:
    store = create_store()
except RuntimeError as err:
    sys.exit(str(err))

# The end of the named day, not its first second.
until = args.until.strip()
if len(until) == 10:
    until += "T23:59:59+00:00"

res = subs.extend_trial(store, repo_for(store), args.school_id, until,
                        actor="operator:script", reason=args.reason)
if not res.get("ok"):
    sys.exit("Could not extend the trial: " + str(res.get("error")))
entitlements.invalidate(args.school_id)
sub = res["subscription"]
print("Trial extended.")
print("  school:     ", args.school_id)
print("  status:     ", sub.get("status"))
print("  trial ends: ", sub.get("trial_ends_at"))
print("\nThe school's computers pick this up at their next licence check (Settings ->")
print("Online & Sync shows it under 'Renews by' once they have).")
