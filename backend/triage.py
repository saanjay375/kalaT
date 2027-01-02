"""Read-only local triage of synthetic correction reports. Never expose to guests."""

import re
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

from corrections import CATEGORIES, _cutoff, _utc


def _validate(pattern: str, value: object) -> None:
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise ValueError("Invalid case field")


def _deadlines(listings: dict) -> dict[str, datetime]:
    if not isinstance(listings, dict):
        raise ValueError("Invalid catalogue")
    deadlines = {}
    for key, metadata in listings.items():
        _validate(r"(?:in|au)-[a-z0-9-]{1,61}", key)
        if not isinstance(metadata, dict):
            raise ValueError("Invalid catalogue")
        expiry = _cutoff(metadata.get("expires"))
        if metadata.get("ends") is not None:
            expiry = min(expiry, _cutoff(metadata["ends"]))
        deadlines[key] = expiry
    return deadlines


def _snapshot(database: Path):
    try:
        path = Path(database).resolve(strict=True)
        if path.is_relative_to(Path(__file__).resolve().parents[1]) or not path.is_file():
            raise ValueError("Private database required")
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
            db.execute("BEGIN")
            tables = db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            if not {("corrections",), ("handoff_events",)}.issubset(tables):
                raise ValueError("Invalid queue schema")
            reports = db.execute(
                "SELECT report_id, listing_id, category, reported_utc, confirmed FROM corrections"
            ).fetchall()
            events = db.execute(
                "SELECT report_id, kind, operator, utc_iso FROM handoff_events ORDER BY kind"
            ).fetchall()
            return reports, events
    except (OSError, RuntimeError, TypeError, sqlite3.Error):
        raise ValueError("Cannot read queue") from None


def _timestamp(value: object) -> datetime | None:
    try:
        return _cutoff(value)
    except ValueError:
        return None


def read_cases(
    database: Path,
    listings: dict,
    *,
    now: datetime,
    paused: str | None = None,
    reference: str | None = None,
) -> list[dict]:
    """Return open cases or a single exact receipt, including legacy confirmations."""
    instant = _utc(now)
    if paused not in (None, "in", "au"):
        raise ValueError("Invalid paused market")
    if reference is not None:
        _validate(r"[a-f0-9]{32}", reference)
    deadlines = _deadlines(listings)
    reports, events = _snapshot(database)
    histories = {}
    for receipt, kind, alias, stamp in events:
        _validate(r"[a-f0-9]{32}", receipt)
        _validate(r"reviewer-[1-9][0-9]{0,3}", alias)
        histories.setdefault(receipt, []).append((kind, alias, _timestamp(stamp)))

    suppressed = {key for _, key, _, _, confirmed in reports if confirmed == 1}
    seen = set()
    issues = set()
    cases = []
    for receipt, key, category, stamp, confirmed in reports:
        _validate(r"[a-f0-9]{32}", receipt)
        _validate(r"(?:in|au)-[a-z0-9-]{1,61}", key)
        if receipt in seen or category not in CATEGORIES or confirmed not in (0, 1):
            raise ValueError("Invalid report")
        if (key, category) in issues:
            raise ValueError("Duplicate issue")
        issues.add((key, category))
        seen.add(receipt)
        history = histories.pop(receipt, [])
        if history:
            expected = ["assigned", "confirmed"] if confirmed else ["assigned"]
            if [row[0] for row in history] != expected or history[0][1] != history[-1][1]:
                raise ValueError("Invalid handoff history")
        if (reference is None and confirmed) or (reference is not None and receipt != reference):
            continue

        flags = []
        if key in suppressed:
            flags.append("suppressed")
        if paused and key.startswith(paused + "-"):
            flags.append("paused")
        if key not in deadlines:
            flags.append("missing")
        elif instant >= deadlines[key]:
            flags.append("expired")

        reported = _timestamp(stamp)
        times = [reported, *(row[2] for row in history), instant]
        if None in times or times != sorted(times):
            flags.append("clock")
        age = instant - reported if reported and reported <= instant else None
        case = dict(
            reference=receipt,
            listing_id=key,
            category=category,
            reported_utc=reported.isoformat() if reported else None,
            age_seconds=age.days * 86400 + age.seconds if age is not None else None,
            state="confirmed" if confirmed else "assigned" if history else "pending",
            reviewer=history[0][1] if history else None,
            priority="urgent" if category in ("unavailable", "contact", "location") else "normal",
            flags=flags,
            history=[(kind, alias, t.isoformat() if t else None) for kind, alias, t in history],
        )
        order = (
            bool(flags),
            case["priority"] != "urgent",
            reported or datetime.max.replace(tzinfo=UTC),
            receipt,
        )
        cases.append((order, case))
    if histories:
        raise ValueError("Invalid handoff history")
    if reference is not None and not cases:
        raise LookupError("Unknown report")
    return [case for _, case in sorted(cases)]
