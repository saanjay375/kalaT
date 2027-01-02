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


def test_missing_queue_fails_closed(store, tmp_path):
    path = tmp_path / "reports.sqlite"
    store.confirm_dispute(store.report("in-01", "price", now=NOW))
    path.unlink()
    with pytest.raises(sqlite3.OperationalError):
        store.visible_ids(now=NOW)
    assert not path.exists()
