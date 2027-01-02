import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from corrections import CATEGORIES, CorrectionStore

NOW = datetime(2027, 2, 6, 1, tzinfo=UTC)
LISTINGS = {
    "in-01": {"expires": "2027-02-07T06:30:00+05:30"},
    "au-01": {"expires": NOW + timedelta(days=2), "ends": "2027-02-06T13:00:00+11:00"},
}


@pytest.fixture
def store(tmp_path):
    CorrectionStore.initialize(tmp_path / "reports.sqlite")
    return CorrectionStore(tmp_path / "reports.sqlite", LISTINGS)


def test_receipt_is_opaque_and_pending_reports_do_not_hide(store, tmp_path):
    first = store.report("in-01", "price", now=NOW)
    assert UUID(first).version == 4
    assert store.report("in-01", "price", now=NOW + timedelta(minutes=1)) == first
    second = store.report("au-01", "price", now=NOW)
    third = store.report("in-01", "hours", now=NOW)
    assert len({first, second, third}) == 3
    assert store.visible_ids(now=NOW) == ["in-01", "au-01"]
    with closing(sqlite3.connect(tmp_path / "reports.sqlite")) as db:
        assert db.execute("SELECT count(*) FROM corrections").fetchone() == (3,)
        assert db.execute("SELECT * FROM corrections WHERE report_id = ?", (first,)).fetchone() == (
            first,
            "in-01",
            "price",
            NOW.isoformat(),
            0,
        )


def test_trusted_dispute_persists_and_suppresses_all_categories(store, tmp_path):
    receipt = store.report("au-01", "unavailable", now=NOW)
    moderator = CorrectionStore(tmp_path / "reports.sqlite", LISTINGS)
    with pytest.raises(LookupError):
        moderator.confirm_dispute("not-a-receipt")
    moderator.confirm_dispute(receipt)
    moderator.confirm_dispute(receipt)
    assert store.visible_ids(now=NOW) == ["in-01"]
    assert CorrectionStore(tmp_path / "reports.sqlite", LISTINGS).visible_ids(now=NOW) == ["in-01"]
    for reason in CATEGORIES:
        with pytest.raises(LookupError):
            store.report("au-01", reason, now=NOW)


def test_cutoffs_are_exclusive_and_recomputed(store):
    end = NOW + timedelta(hours=1)
    expiry = NOW + timedelta(days=1)
    assert store.visible_ids(now=end - timedelta(microseconds=1)) == ["in-01", "au-01"]
    assert store.visible_ids(now=end) == ["in-01"]
    assert store.visible_ids(now=expiry) == []
    for listing_id, when in [("au-01", end), ("in-01", expiry)]:
        with pytest.raises(LookupError):
            store.report(listing_id, "other", now=when)


def test_earlier_expiry_wins(tmp_path):
    listings = {"au-01": dict(LISTINGS["au-01"], expires=NOW)}
    CorrectionStore.initialize(tmp_path / "private.sqlite")
    assert not CorrectionStore(tmp_path / "private.sqlite", listings).visible_ids(now=NOW)


def test_reject_non_categories_and_unknown_ids(store):
    for invalid_id in ["in-02", "IN-01", "", None, []]:
        with pytest.raises(LookupError):
            store.report(invalid_id, "price", now=NOW)
    for invalid_category in ["Price", "my personal information", "", None, []]:
        with pytest.raises(ValueError):
            store.report("in-01", invalid_category, now=NOW)


@pytest.mark.parametrize(
    "input_data",
    [
        {"in-01": {}},
        {"in-01": {"expires": "invalid"}},
        {"in-01": {"expires": NOW, "ends": "2027-02-06T12:00:00"}},
        {"in-01": {"expires": NOW.replace(tzinfo=None)}},
        {"in-01": {"expires": "0001-01-01T00:00:00+11:00"}},
        {"  ": {"expires": NOW}},
    ],
)
def test_reject_invalid_metadata_before_opening_database(tmp_path, input_data):
    path = tmp_path / "invalid.sqlite"
    with pytest.raises(ValueError):
        CorrectionStore(path, input_data)
    assert not path.exists()


def test_require_aware_clock(store):
    naive = NOW.replace(tzinfo=None)
    with pytest.raises(ValueError):
        store.visible_ids(now=naive)
    with pytest.raises(ValueError):
        store.report("in-01", "other", now=naive)


def test_concurrent_retry_returns_single_receipt(store):
    with ThreadPoolExecutor(max_workers=4) as pool:
        receipts = list(pool.map(lambda _: store.report("in-01", "contact", now=NOW), range(8)))
    assert len(set(receipts)) == 1


def test_reject_checkout_path():
    from pathlib import Path

    with pytest.raises(ValueError, match="private directory"):
        CorrectionStore(Path(__file__).with_name("private.sqlite"), LISTINGS)
    with pytest.raises(ValueError, match="private directory"):
        CorrectionStore.initialize(Path(__file__).with_name("private.sqlite"))


def test_missing_queue_fails_closed(store, tmp_path):
    path = tmp_path / "reports.sqlite"
    store.confirm_dispute(store.report("in-01", "price", now=NOW))
    path.unlink()
    with pytest.raises(sqlite3.OperationalError):
        store.visible_ids(now=NOW)
    with pytest.raises(sqlite3.OperationalError):
        CorrectionStore(path, LISTINGS)
    assert not path.exists()


def test_initialize_once_preserves_decisions(tmp_path):
    path = tmp_path / "private" / "queue.sqlite"
    CorrectionStore.initialize(path)
    queue = CorrectionStore(path, LISTINGS)
    queue.confirm_dispute(queue.report("in-01", "price", now=NOW))
    before = path.read_bytes()
    with pytest.raises(FileExistsError):
        CorrectionStore.initialize(path)
    assert path.read_bytes() == before
    assert CorrectionStore(path, LISTINGS).visible_ids(now=NOW) == ["au-01"]


# Independent copy of the original pre-handoff schema.
LEGACY = """
    CREATE TABLE IF NOT EXISTS corrections (
        report_id TEXT PRIMARY KEY NOT NULL,
        listing_id TEXT NOT NULL,
        category TEXT NOT NULL,
        reported_utc TEXT NOT NULL,
        confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0,1)),
        UNIQUE (listing_id, category)
    )
"""


@pytest.mark.parametrize(
    "schema",
    [
        "",
        "CREATE TABLE unrelated (id TEXT)",
        "CREATE TABLE corrections (report_id TEXT PRIMARY KEY)",
        LEGACY.replace(",\n        UNIQUE (listing_id, category)", ""),
        LEGACY.replace("CHECK (confirmed IN (0,1))", ""),
        LEGACY + "; CREATE TABLE handoff_events (report_id TEXT)",
    ],
)
def test_wrong_queue_rejected_without_changes(tmp_path, schema):
    path = tmp_path / "reports.sqlite"
    with closing(sqlite3.connect(path)) as db:
        db.executescript(schema)
    before = path.read_bytes()
    with pytest.raises(sqlite3.DatabaseError):
        CorrectionStore(path, LISTINGS)
    with pytest.raises(FileExistsError):
        CorrectionStore.initialize(path)
    assert path.read_bytes() == before


def test_upgrade_unmarked_queue_preserves_assignment(store, tmp_path):
    path = tmp_path / "reports.sqlite"
    receipt = store.report("in-01", "price", now=NOW)
    store.assign(receipt, "reviewer-1", now=NOW)
    history = store.history(receipt)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("PRAGMA user_version = 0")
    assert CorrectionStore(path, LISTINGS).history(receipt) == history
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("PRAGMA user_version").fetchone() == (1,)
    reopened = CorrectionStore(path, LISTINGS)
    reopened.resolve(receipt, "reviewer-1", now=NOW)
    assert reopened.visible_ids(now=NOW) == ["au-01"]


def test_renamed_handoff_table_is_not_a_legacy_queue(store, tmp_path):
    path = tmp_path / "reports.sqlite"
    receipt = store.report("in-01", "price", now=NOW)
    store.assign(receipt, "reviewer-1", now=NOW)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("PRAGMA user_version = 0")
        db.execute("ALTER TABLE handoff_events RENAME TO handoff_events_backup")
    before = path.read_bytes()
    with pytest.raises(sqlite3.DatabaseError, match="Ambiguous"):
        CorrectionStore(path, LISTINGS)
    assert path.read_bytes() == before


@pytest.mark.parametrize("legacy", [False, True])
def test_missing_handoff_table_after_setup_stops_restart(tmp_path, legacy):
    path = tmp_path / "queue.sqlite"
    if legacy:
        with closing(sqlite3.connect(path)) as db:
            db.executescript(LEGACY)
        CorrectionStore(path, LISTINGS)
    else:
        CorrectionStore.initialize(path)
    with closing(sqlite3.connect(path)) as db, db:
        assert db.execute("PRAGMA user_version").fetchone() == (1,)
        db.execute("DROP TABLE handoff_events")
    before = path.read_bytes()
    with pytest.raises(sqlite3.DatabaseError, match="Ambiguous"):
        CorrectionStore(path, LISTINGS)
    assert path.read_bytes() == before


def test_unknown_queue_version_is_preserved(store, tmp_path):
    path = tmp_path / "reports.sqlite"
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("PRAGMA user_version = 2")
    before = path.read_bytes()
    with pytest.raises(sqlite3.DatabaseError, match="version"):
        CorrectionStore(path, LISTINGS)
    assert path.read_bytes() == before


def test_legacy_receipts_and_suppression_survive_handoff_migration(tmp_path):
    path = tmp_path / "reports.sqlite"
    closed, pending = "a" * 32, "b" * 32
    with closing(sqlite3.connect(path)) as db, db:
        db.execute(LEGACY)
        db.executemany(
            "INSERT INTO corrections VALUES (?, ?, ?, ?, ?)",
            [
                (closed, "in-01", "price", NOW.isoformat(), 1),
                (pending, "au-01", "hours", NOW.isoformat(), 0),
            ],
        )
    queue = CorrectionStore(path, LISTINGS)
    assert queue.visible_ids(now=NOW) == ["au-01"]
    assert queue.history(closed) == []
    assert queue.report("au-01", "hours", now=NOW) == pending
    queue.assign(pending, "reviewer-1", now=NOW)
    reopened = CorrectionStore(path, LISTINGS)
    reopened.resolve(pending, "reviewer-1", now=NOW)
    assert reopened.visible_ids(now=NOW) == []
