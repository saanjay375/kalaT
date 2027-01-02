"""Private, local correction queue for one catalogue snapshot.

Keep the database in an access-controlled directory outside the application.
Rebuild the store with fresh metadata whenever the catalogue changes. Listing
IDs must remain stable and must never be reassigned to a different listing.
"""

import re
import sqlite3
from collections.abc import Mapping
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

CATEGORIES = ("price", "hours", "location", "contact", "unavailable", "other")

_CORRECTIONS = """
    CREATE TABLE corrections (
        report_id TEXT PRIMARY KEY NOT NULL,
        listing_id TEXT NOT NULL,
        category TEXT NOT NULL,
        reported_utc TEXT NOT NULL,
        confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0,1)),
        UNIQUE (listing_id, category)
    )
"""
_HANDOFF = """
    CREATE TABLE handoff_events (
        report_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('assigned', 'confirmed')),
        operator TEXT NOT NULL,
        utc_iso TEXT NOT NULL,
        PRIMARY KEY (report_id, kind)
    )
"""


def _private_database(path: str | Path) -> Path:
    database = Path(path).resolve()
    if database.is_relative_to(Path(__file__).resolve().parents[1]):
        raise ValueError("Use a private directory outside the application")
    return database


def _schema_tokens(statement: str) -> list[str]:
    # Both shipped schemas use simple identifiers and single-quoted literals.
    # Ignore formatting and keyword case while preserving exact CHECK values.
    return [
        token if token.startswith("'") else token.lower()
        for token in re.findall(r"'[^']*'|\w+|[^\s]", statement)
    ]


def _verify_queue(db: sqlite3.Connection) -> None:
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if version not in (0, 1):
        raise sqlite3.DatabaseError("Unknown correction queue version")
    tables = dict(db.execute("SELECT name, sql FROM sqlite_master WHERE type='table'"))
    if _schema_tokens(tables.get("corrections", "")) != _schema_tokens(_CORRECTIONS):
        raise sqlite3.DatabaseError("Invalid correction queue schema")
    if "handoff_events" not in tables:
        # The original queue predates reviewer handoff. Keep all receipts and decisions.
        if version != 0 or set(tables) != {"corrections"}:
            raise sqlite3.DatabaseError("Ambiguous legacy correction queue")
        db.execute(_HANDOFF)
    elif _schema_tokens(tables["handoff_events"]) != _schema_tokens(_HANDOFF):
        raise sqlite3.DatabaseError("Invalid correction queue schema")
    if version == 0:
        # Both earlier releases were unmarked. Record the verified schema in
        # the same transaction so a missing handoff table cannot look legacy.
        db.execute("PRAGMA user_version = 1")


def _utc(value: datetime) -> datetime:
    if not isinstance(value, datetime) or value.utcoffset() is None:
        raise ValueError("An offset-aware time is required")
    try:
        return value.astimezone(UTC)
    except OverflowError as exc:
        raise ValueError("Time outside supported range") from exc


def _cutoff(value: object) -> datetime:
    if isinstance(value, str) and "T" in value:
        value = datetime.fromisoformat(value)
    if not isinstance(value, datetime):
        raise ValueError("Invalid catalogue cutoff")
    return _utc(value)


class CorrectionStore:
    @staticmethod
    def initialize(path: str | Path) -> None:
        """Reserve a new private queue explicitly. Never replace an existing file."""
        database = _private_database(path)
        database.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        Path(path).touch(mode=0o600, exist_ok=False)
        with closing(sqlite3.connect(database.as_uri() + "?mode=rw", uri=True)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute(_CORRECTIONS)
            db.execute(_HANDOFF)
            db.execute("PRAGMA user_version = 1")

    def __init__(self, path: str | Path, listings: Mapping[str, Mapping[str, object]]) -> None:
        database = _private_database(path)
        self._cutoffs = {}
        for listing_id, metadata in listings.items():
            if not isinstance(listing_id, str) or not re.fullmatch(
                "[a-z0-9][a-z0-9-]{1,63}", listing_id
            ):
                raise ValueError("Invalid listing ID")
            expiry = _cutoff(metadata.get("expires"))
            if metadata.get("ends") is not None:
                expiry = min(expiry, _cutoff(metadata["ends"]))
            self._cutoffs[listing_id] = expiry

        # Startup and later reads must never recreate a lost suppression history.
        self._uri = database.as_uri() + "?mode=rw"
        with closing(sqlite3.connect(self._uri, uri=True)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            _verify_queue(db)

    def visible_ids(self, *, now: datetime) -> list[str]:
        return list(self.visible_cutoffs(now=now))

    def visible_cutoffs(self, *, now: datetime) -> dict[str, datetime]:
        """Re-evaluate both deadlines and confirmed disputes on every request."""
        instant = _utc(now)
        with closing(sqlite3.connect(self._uri, uri=True)) as db:
            hidden = {
                row[0]
                for row in db.execute(
                    "SELECT DISTINCT listing_id FROM corrections WHERE confirmed = 1"
                )
            }
        return {
            key: end for key, end in self._cutoffs.items() if instant < end and key not in hidden
        }

    def report(self, listing_id: str, category: str, *, now: datetime) -> str:
        """Return the same receipt for repeated reports of one issue."""
        if category not in CATEGORIES:
            raise ValueError("Invalid correction category")
        instant = _utc(now)
        if (
            not isinstance(listing_id, str)
            or listing_id not in self._cutoffs
            or instant >= self._cutoffs[listing_id]
        ):
            raise LookupError("Listing unavailable")
        with closing(sqlite3.connect(self._uri, uri=True)) as db, db:
            # Serialize against other writers so a simultaneous moderation
            # decision cannot slip between checking visibility and inserting.
            db.execute("BEGIN IMMEDIATE")
            if db.execute(
                "SELECT 1 FROM corrections WHERE listing_id = ? AND confirmed = 1", (listing_id,)
            ).fetchone():
                raise LookupError("Listing unavailable")
            db.execute(
                """INSERT INTO corrections (report_id, listing_id, category, reported_utc)
                   VALUES (?, ?, ?, ?) ON CONFLICT (listing_id, category) DO NOTHING""",
                (uuid4().hex, listing_id, category, instant.isoformat()),
            )
            return db.execute(
                "SELECT report_id FROM corrections WHERE listing_id = ? AND category = ?",
                (listing_id, category),
            ).fetchone()[0]

    @staticmethod
    def _receipt(db: sqlite3.Connection, report_id: str) -> tuple[str, int]:
        if not isinstance(report_id, str):
            raise LookupError("Unknown report")
        row = db.execute(
            "SELECT reported_utc, confirmed FROM corrections WHERE report_id = ?", (report_id,)
        ).fetchone()
        if row is None:
            raise LookupError("Unknown report")
        return row

    @staticmethod
    def _events(db: sqlite3.Connection, report_id: str) -> list[tuple[str, str, str]]:
        return db.execute(
            """SELECT kind, operator, utc_iso FROM handoff_events
               WHERE report_id = ? ORDER BY CASE kind WHEN 'assigned' THEN 1 ELSE 2 END""",
            (report_id,),
        ).fetchall()

    def history(self, report_id: str) -> list[tuple[str, str, str]]:
        """Private handoff events only. Legacy confirmations have no recorded operator."""
        with closing(sqlite3.connect(self._uri, uri=True)) as db:
            self._receipt(db, report_id)
            return self._events(db, report_id)

    def assign(self, report_id: str, operator: str, *, now: datetime) -> None:
        """Assign a pending report once. The trusted caller supplies a reviewer alias."""
        self._handoff(report_id, operator, now, "assigned")

    def resolve(self, report_id: str, operator: str, *, now: datetime) -> None:
        """Confirm a dispute and record the assignee's decision in one transaction."""
        self._handoff(report_id, operator, now, "confirmed")

    def _handoff(self, report_id: str, operator: str, now: datetime, kind: str) -> None:
        if not isinstance(operator, str) or not re.fullmatch(r"reviewer-[1-9][0-9]{0,3}", operator):
            raise ValueError("Invalid reviewer alias")
        instant = _utc(now)
        with closing(sqlite3.connect(self._uri, uri=True)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            reported, confirmed = self._receipt(db, report_id)
            events = self._events(db, report_id)
            if instant < _cutoff(events[-1][2] if events else reported):
                raise ValueError("Handoff time precedes the previous action")
            if events and events[0][1] != operator:
                raise RuntimeError("Report belongs to another reviewer")
            if kind == "assigned":
                if confirmed:
                    raise RuntimeError("Report already confirmed")
                if events:
                    return
            else:
                if not events:
                    raise RuntimeError("Assignment required")
                if confirmed:
                    return
                db.execute("UPDATE corrections SET confirmed = 1 WHERE report_id = ?", (report_id,))
            db.execute(
                """INSERT INTO handoff_events (report_id, kind, operator, utc_iso)
                   VALUES (?, ?, ?, ?)""",
                (report_id, kind, operator, instant.isoformat()),
            )

    def confirm_dispute(self, report_id: str) -> None:
        """Legacy trusted confirmation only. Assigned reports must go through resolve."""
        with closing(sqlite3.connect(self._uri, uri=True)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            _, confirmed = self._receipt(db, report_id)
            if confirmed:
                return
            if self._events(db, report_id):
                raise RuntimeError("Assigned report requires its reviewer")
            db.execute("UPDATE corrections SET confirmed = 1 WHERE report_id = ?", (report_id,))
