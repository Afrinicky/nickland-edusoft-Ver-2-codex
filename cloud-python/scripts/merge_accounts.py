"""Fold one of a school's accounts into another, from a terminal.

  DATABASE_URL="postgres://…?sslmode=require" \
  python scripts/merge_accounts.py ave-maria-school-acherensua avemariaschool.ach admin

The second account stays. It keeps its username, takes the more recently
changed password of the two, and takes over the sign-in email; the first is
removed online now and from each of the school's computers at their next sync.

Use the DIRECT Neon connection string, as for enrol_school.py.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app import identity                      # noqa: E402
from app.store import create_store            # noqa: E402

parser = argparse.ArgumentParser(description="Merge one account into another.")
parser.add_argument("school_id", help="e.g. ave-maria-school-acherensua")
parser.add_argument("remove", help="the account to remove, e.g. avemariaschool.ach")
parser.add_argument("keep", help="the account that stays, e.g. admin")
args = parser.parse_args()

try:
    store = create_store()
except RuntimeError as err:
    sys.exit(str(err))

res = identity.merge_accounts(store, args.school_id, args.remove, args.keep)
if not res.get("ok"):
    sys.exit("Could not merge: " + str(res.get("error")))
print("Accounts merged.")
print("  kept:      ", res["kept"])
print("  removed:   ", res["removed"])
print("  email(s):  ", ", ".join(e for e in res["emails"] if e) or "-")
print("  password:  ", "from the removed account (changed more recently)"
      if res["password_from_removed"] else "the kept account's own")
print("\nEach computer picks this up at its next sync and licence check.")
