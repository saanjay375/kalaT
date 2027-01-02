"""Acceptance checks for private triage using only disposable queues."""

import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta

import pytest

from corrections import CorrectionStore
from triage import read_cases

NOW = datetime(2027, 1, 4, tzinfo=UTC)
EARLIER = NOW - timedelta(minutes=30)
LATER = NOW + timedelta(hours=3)
LISTINGS = {
    "in-01": {"expires": LATER.isoformat()},
    "au-01": {"expires": LATER.isoformat(), "ends": "2027-01-04T12:00:00+11:00"},
}
ROLE = "reviewer-2"


@pytest.fixture
def database(tmp_path):
    return tmp_path / "cases.sqlite"


@pytest.fixture
def store(database):
    CorrectionStore.initialize(database)
    return CorrectionStore(database, LISTINGS)


def test_original_age_and_assignment_survive_retries(store, database):
    assert read_cases(database, LISTINGS, now=NOW) == []
    ref = store.report("in-01", "contact", now=EARLIER)
    store.assign(ref, ROLE, now=NOW)
    assert store.report("in-01", "contact", now=NOW) == ref
    before = database.read_bytes()
    local_now = datetime.fromisoformat("2027-01-04T05:30:00+05:30")
    expected = {
        "reference": ref,
        "listing_id": "in-01",
        "category": "contact",
        "reported_utc": EARLIER.isoformat(),
        "age_seconds": 1800,
        "state": "assigned",
        "reviewer": ROLE,
        "priority": "urgent",
        "flags": [],
        "history": [("assigned", ROLE, NOW.isoformat())],
    }
    assert read_cases(database, LISTINGS, now=local_now) == [expected]
    assert read_cases(database, LISTINGS, now=NOW, reference=ref) == [expected]
    assert database.read_bytes() == before


def test_priority_then_age_then_reference_across_markets(store, database):
    hidden = store.report("au-01", "location", now=EARLIER)
    hidden_normal = store.report("au-01", "other", now=EARLIER)
    oldest = store.report("in-01", "contact", now=EARLIER)
    tied = [store.report("in-01", reason, now=NOW) for reason in ("location", "unavailable")]
    normal = store.report("in-01", "price", now=EARLIER)
    rows = read_cases(database, LISTINGS, now=NOW, paused="au")
    assert [row["reference"] for row in rows] == [
        oldest,
        *sorted(tied),
        normal,
        hidden,
        hidden_normal,
    ]
    assert [row["priority"] for row in rows] == [
        "urgent",
        "urgent",
        "urgent",
        "normal",
        "urgent",
        "normal",
    ]
    assert all(row["state"] == "pending" and row["reviewer"] is None for row in rows)
    assert rows[1]["age_seconds"] == 0
    assert rows[-1]["flags"] == ["paused"]


def test_confirmation_does_not_close_other_issues(store, database):
    confirmed = store.report("au-01", "contact", now=EARLIER)
    sibling = store.report("au-01", "hours", now=EARLIER)
    store.assign(sibling, ROLE, now=EARLIER)
    store.assign(confirmed, "reviewer-1", now=EARLIER)
    store.resolve(confirmed, "reviewer-1", now=NOW)
    before = database.read_bytes()
    (row,) = read_cases(database, LISTINGS, now=NOW)
    assert row["reference"] == sibling
    assert row["state"] == "assigned" and row["reviewer"] == ROLE
    assert row["history"] == store.history(sibling)
    assert row["flags"] == ["suppressed"]
    (closed,) = read_cases(database, LISTINGS, now=NOW, reference=confirmed)
    assert closed["state"] == "confirmed" and closed["reviewer"] == "reviewer-1"
    assert closed["history"] == store.history(confirmed)
    assert closed["flags"] == ["suppressed"]
    end = NOW + timedelta(hours=1)
    (row,) = read_cases(database, LISTINGS, now=end, paused="au")
    assert set(row["flags"]) == {"suppressed", "expired", "paused"}
    (row,) = read_cases(database, {}, now=end, paused="au")
    assert set(row["flags"]) == {"suppressed", "missing", "paused"}
    assert database.read_bytes() == before


def test_legacy_confirmation_has_no_invented_history(store, database):
    ref = store.report("in-01", "location", now=NOW)
    store.confirm_dispute(ref)
    assert read_cases(database, LISTINGS, now=NOW) == []
    (row,) = read_cases(database, LISTINGS, now=NOW, reference=ref)
    assert row["state"] == "confirmed"
    assert row["reviewer"] is None and row["history"] == []


def test_expiry_is_exclusive(store, database):
    store.report("in-01", "other", now=NOW)
    (active,) = read_cases(database, LISTINGS, now=LATER - timedelta(microseconds=1))
    (expired,) = read_cases(database, LISTINGS, now=LATER)
    assert active["flags"] == []
    assert expired["flags"] == ["expired"]


@pytest.mark.parametrize("timestamp", ["invalid", "2027-01-04T00:00:00", LATER.isoformat()])
def test_bad_or_future_report_time_has_no_age(store, database, timestamp):
    store.report("in-01", "price", now=EARLIER)
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("UPDATE corrections SET reported_utc = ?", (timestamp,))
    (row,) = read_cases(database, LISTINGS, now=NOW)
    assert row["flags"] == ["clock"]
    assert row["age_seconds"] is None
    assert row["reported_utc"] == (LATER.isoformat() if timestamp == LATER.isoformat() else None)


def test_invalid_event_timestamp_is_flagged(store, database):
    ref = store.report("in-01", "other", now=EARLIER)
    store.assign(ref, ROLE, now=NOW)
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("UPDATE handoff_events SET utc_iso = 'invalid'")
    (row,) = read_cases(database, LISTINGS, now=NOW)
    assert row["flags"] == ["clock"]
    assert row["history"] == [("assigned", ROLE, None)]


def test_invalid_selection_and_clock(store, database):
    with pytest.raises(LookupError):
        read_cases(database, LISTINGS, now=NOW, reference="a" * 32)
    for reference in ("", "partial", "A" * 32):
        with pytest.raises(ValueError):
            read_cases(database, LISTINGS, now=NOW, reference=reference)
    with pytest.raises(ValueError):
        read_cases(database, LISTINGS, now=NOW, paused="other")
    with pytest.raises(ValueError):
        read_cases(database, LISTINGS, now=NOW.replace(tzinfo=None))


def test_incompatible_duplicate_issue(store, database):
    ref = store.report("in-01", "price", now=NOW)
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("ALTER TABLE corrections RENAME TO original")
        db.execute("CREATE TABLE corrections AS SELECT * FROM original")
        db.execute(
            "INSERT INTO corrections SELECT ?, listing_id, category, reported_utc, confirmed "
            "FROM original",
            ("a" * 32 if ref != "a" * 32 else "b" * 32,),
        )
    with pytest.raises(ValueError, match="Duplicate issue"):
        read_cases(database, LISTINGS, now=NOW)


def test_absent_or_incompatible_queue_is_not_initialized(database):
    with pytest.raises(ValueError):
        read_cases(database, LISTINGS, now=NOW)
    assert not database.exists()
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("CREATE TABLE unrelated (id INTEGER)")
    before = database.read_bytes()
    with pytest.raises(ValueError):
        read_cases(database, LISTINGS, now=NOW)
    assert database.read_bytes() == before
