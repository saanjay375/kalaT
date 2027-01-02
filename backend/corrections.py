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
    def __init__(self, path: str | Path, listings: Mapping[str, Mapping[str, object]]) -> None:
        database = Path(path).resolve()
        if database.is_relative_to(Path(__file__).resolve().parents[1]):
            raise ValueError("Use a private directory outside the application")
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

        # Open an existing private database on subsequent reads. Losing the file
        # must not silently reset previously confirmed disputes.
        self._uri = database.as_uri() + "?mode=rw"
        with closing(sqlite3.connect(database)) as db, db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS corrections (
                    report_id TEXT PRIMARY KEY NOT NULL,
                    listing_id TEXT NOT NULL,
                    category TEXT NOT NULL,
                    reported_utc TEXT NOT NULL,
                    confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0,1)),
                    UNIQUE (listing_id, category)
                )
            """)

    def visible_ids(self, *, now: datetime) -> list[str]:
        """Re-evaluate both deadlines and confirmed disputes on every request."""
        instant = _utc(now)
        with closing(sqlite3.connect(self._uri, uri=True)) as db:
            hidden = {
                row[0]
                for row in db.execute(
                    "SELECT DISTINCT listing_id FROM corrections WHERE confirmed = 1"
                )
            }
        return [key for key, end in self._cutoffs.items() if instant < end and key not in hidden]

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

    def confirm_dispute(self, report_id: str) -> None:
        """Trusted moderation only. Never expose this as a guest operation."""
        with closing(sqlite3.connect(self._uri, uri=True)) as db, db:
            result = db.execute(
                "UPDATE corrections SET confirmed = 1 WHERE report_id = ?", (report_id,)
            )
            if result.rowcount != 1:
                raise LookupError("Unknown report")
