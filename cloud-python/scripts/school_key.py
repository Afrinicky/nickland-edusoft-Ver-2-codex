"""Check a school's sync key against the database, or issue a new one.

  DATABASE_URL="postgres://…?sslmode=require" python scripts/school_key.py check
  DATABASE_URL="postgres://…?sslmode=require" python scripts/school_key.py rotate ave-maria-school

`check` asks for the key without echoing it and says whether it belongs to a
school in THIS database, and which database that is (host and name, never the
password). It is the question a desktop's "Could not reach the cloud (401)"
leaves open: is the key wrong, or is it right for a different database than
the one the service is reading?

`rotate` issues a fresh key and prints it once. The old key stops working at
once, so every desktop holding it has to be given the new one.

Keys are stored only as hashes. Neither command can show an existing key.
"""
import argparse
import getpass
import os
import sys
from urllib.parse import urlsplit

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app import platform_api           # noqa: E402
from app.store import create_store     # noqa: E402

parser = argparse.ArgumentParser(description="Check or rotate a school's sync key.")
sub = parser.add_subparsers(dest="cmd", required=True)
sub.add_parser("check", help="say whether a key belongs to a school in this database")
rot = sub.add_parser("rotate", help="issue a new sync key; the old one stops working")
rot.add_argument("school_id")
args = parser.parse_args()

try:
    store = create_store()
except RuntimeError as err:
    sys.exit(str(err))

dsn = urlsplit(os.environ.get("DATABASE_URL", ""))
print(f"Database: {dsn.hostname or '?'} / {(dsn.path or '/').lstrip('/') or '?'}")
schools = store.list_schools() if hasattr(store, "list_schools") else []
print("Schools in it:", ", ".join(s["school_id"] for s in schools) or "none")

if args.cmd == "check":
    key = getpass.getpass("School API key (not shown): ").strip()
    print(f"Key: {len(key)} characters, starts {key[:3]!r}")
    school = store.get_school_by_key(key)
    if school:
        print(f"MATCH: this key belongs to {school['school_id']} in this database.")
        print("If the desktop still gets 401, the service is reading a different")
        print("database: compare this host with the DATABASE_URL secret on the Worker.")
    else:
        print("NO MATCH: no school in this database has this key.")
        print("Issue a new one with:  python scripts/school_key.py rotate <school_id>")
else:
    res = platform_api.rotate_key(store, args.school_id)
    if not res.get("ok"):
        sys.exit(f"Could not rotate: {res.get('error')}")
    print()
    print("New sync key for", res["school_id"], "(shown once):")
    print()
    print(res["api_key"])
    print()
    print("The previous key has stopped working. Paste this one into")
    print("Settings -> Cloud Sync -> School API key on the school's desktop, then Save.")

os._exit(0)  # the pool's worker threads otherwise hold the process open
