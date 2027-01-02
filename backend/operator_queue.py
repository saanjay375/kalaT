"""Local, read-only triage for the fixture preview. No web routes."""

import json
import os
import sqlite3
import sys
from datetime import UTC, datetime
from getpass import getpass
from pathlib import Path

from triage import read_cases

MANIFEST = Path(__file__).resolve().parents[1] / "frontend" / "dist" / "listings.json"
USAGE = "Usage: python operator_queue.py queue | show"


def _format(case):
    flags = ", ".join(case["flags"]) or "none"
    age = case["age_seconds"]
    elapsed = "unknown" if age is None else f"{int(age)}s"
    assigned = (case["history"][0][2] or "unknown") if case["history"] else "-"
    return (
        f"{case['reference']}  {case['listing_id']}  {case['category']}  {case['priority']}  "
        f"{case['state']}  reviewer={case['reviewer'] or '-'}  assigned={assigned}  "
        f"reported={case['reported_utc'] or 'unknown'}  age={elapsed}  flags={flags}"
    )


def main(args: list[str]) -> int:
    if args in (["--help"], ["-h"]):
        print(USAGE)
        return 0
    if args not in (["queue"], ["show"]):
        print(USAGE, file=sys.stderr)
        return 2
    try:
        reference = None
        if args == ["show"]:
            reference = getpass("Receipt: ") if sys.stdin.isatty() else input()
            if not reference:
                raise ValueError("Missing receipt")
        database = Path.home() / ".citytau" / "reports.sqlite"
        if database.resolve().is_relative_to(MANIFEST.parent.resolve()):
            raise ValueError("Database must be private")
        listings = json.loads(MANIFEST.read_text(encoding="utf-8"))
        if not isinstance(listings, dict):
            raise ValueError("Invalid manifest")
        cases = read_cases(
            database,
            listings,
            now=datetime.now(UTC),
            paused=os.environ.get("CITYTAU_DISABLED_MARKET"),
            reference=reference,
        )
    except (
        OSError,
        ValueError,
        TypeError,
        LookupError,
        OverflowError,
        RuntimeError,
        sqlite3.Error,
        EOFError,
    ):
        print("Unable to read the private queue or receipt.", file=sys.stderr)
        return 1

    if reference is None:
        print(
            f"Open issues: {len(cases)}  Affected listings: {len({c['listing_id'] for c in cases})}"
        )
    for case in cases:
        print(_format(case))
        if reference:
            if case["state"] == "confirmed" and not case["history"]:
                print("Confirmed, operator history unavailable.")
            for kind, operator, instant in case["history"]:
                print(f"  {kind}  {operator}  {instant or 'unknown'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
