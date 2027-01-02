"""Local-only correction handoffs using disposable synthetic reports."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime, timedelta
from threading import Barrier

import pytest

from corrections import CorrectionStore

NOW = datetime(2027, 1, 4, tzinfo=UTC)
ASSIGNED = NOW + timedelta(minutes=5)
RESOLVED = NOW + timedelta(hours=2)
OWNER = "reviewer-1"
OTHER = "reviewer-9999"
LISTINGS = {key: {"expires": NOW + timedelta(days=2)} for key in ("in-01", "au-01")}


@pytest.fixture
def path(tmp_path):
    return tmp_path / "private.sqlite"


@pytest.fixture
def store(path):
    CorrectionStore.initialize(path)
    return CorrectionStore(path, LISTINGS)


@pytest.mark.parametrize("listing", LISTINGS)
def test_complete_handoff_is_private_durable_and_idempotent(store, path, listing):
    receipt = store.report(listing, "price", now=NOW)
    assert store.history(receipt) == []
    local_time = datetime.fromisoformat("2027-01-04T11:05:00+11:00")
    store.assign(receipt, OWNER, now=local_time)
    store.assign(receipt, OWNER, now=ASSIGNED)
    store.assign(receipt, OWNER, now=ASSIGNED + timedelta(minutes=1))
    assigned = ("assigned", OWNER, ASSIGNED.isoformat())
    assert store.history(receipt) == [assigned]
    assert store.visible_ids(now=ASSIGNED) == list(LISTINGS)
    assert store.report(listing, "price", now=ASSIGNED) == receipt

    reopened = CorrectionStore(path, LISTINGS)
    reopened.resolve(receipt, OWNER, now=RESOLVED)
    reopened.resolve(receipt, OWNER, now=RESOLVED)
    reopened.resolve(receipt, OWNER, now=RESOLVED + timedelta(minutes=1))
    reopened.confirm_dispute(receipt)
    final = CorrectionStore(path, LISTINGS)
    assert final.history(receipt) == [assigned, ("confirmed", OWNER, RESOLVED.isoformat())]
    assert final.visible_ids(now=RESOLVED) == [key for key in LISTINGS if key != listing]
    with pytest.raises(LookupError):
        final.report(listing, "hours", now=RESOLVED)
    with pytest.raises(RuntimeError):
        final.assign(receipt, OTHER, now=RESOLVED)


def test_unknown_receipt(store):
    with pytest.raises(LookupError):
        store.history("missing")
    for transition in (store.assign, store.resolve):
        with pytest.raises(LookupError):
            transition("missing", OWNER, now=NOW)


@pytest.mark.parametrize(
    "alias",
    [None, "", "reviewer-0", "reviewer-01", "reviewer-10000", "reviewer-1 ", "personal-name"],
)
def test_invalid_alias(store, alias):
    receipt = store.report("in-01", "hours", now=NOW)
    with pytest.raises(ValueError):
        store.assign(receipt, alias, now=ASSIGNED)
    assert not store.history(receipt)
    store.assign(receipt, OWNER, now=ASSIGNED)
    with pytest.raises(ValueError):
        store.resolve(receipt, alias, now=RESOLVED)
    assert store.history(receipt) == [("assigned", OWNER, ASSIGNED.isoformat())]


def test_chronology_and_equal_timestamps(store):
    receipt = store.report("au-01", "hours", now=NOW)
    for invalid in (ASSIGNED.replace(tzinfo=None), NOW - timedelta(microseconds=1)):
        with pytest.raises(ValueError):
            store.assign(receipt, OWNER, now=invalid)
    store.assign(receipt, OWNER, now=ASSIGNED)
    for invalid in (RESOLVED.replace(tzinfo=None), ASSIGNED - timedelta(microseconds=1)):
        with pytest.raises(ValueError):
            store.resolve(receipt, OWNER, now=invalid)
    store.resolve(receipt, OWNER, now=ASSIGNED)
    assert store.history(receipt) == [
        (kind, OWNER, ASSIGNED.isoformat()) for kind in ("assigned", "confirmed")
    ]


def test_only_assignee_can_confirm(store):
    receipt = store.report("in-01", "hours", now=NOW)
    with pytest.raises(RuntimeError):
        store.resolve(receipt, OWNER, now=NOW)
    store.assign(receipt, OWNER, now=ASSIGNED)
    with pytest.raises(RuntimeError):
        store.assign(receipt, OTHER, now=ASSIGNED)
    with pytest.raises(RuntimeError):
        store.resolve(receipt, OTHER, now=RESOLVED)
    with pytest.raises(RuntimeError):
        store.confirm_dispute(receipt)
    assert store.visible_ids(now=RESOLVED) == list(LISTINGS)
    assert store.history(receipt) == [("assigned", OWNER, ASSIGNED.isoformat())]


def test_legacy_confirmation_does_not_invent_a_handoff(store, path):
    receipt = store.report("au-01", "location", now=NOW)
    store.confirm_dispute(receipt)
    reopened = CorrectionStore(path, LISTINGS)
    reopened.confirm_dispute(receipt)
    assert reopened.history(receipt) == []
    assert reopened.visible_ids(now=RESOLVED) == ["in-01"]
    with pytest.raises(RuntimeError):
        reopened.assign(receipt, OWNER, now=ASSIGNED)


def test_concurrent_assignment_has_one_winner(store):
    receipt = store.report("in-01", "location", now=NOW)
    ready = Barrier(2)

    def claim(alias):
        ready.wait(timeout=5)
        try:
            store.assign(receipt, alias, now=ASSIGNED)
        except RuntimeError:
            return None
        return alias

    with ThreadPoolExecutor(max_workers=2) as pool:
        winners = [alias for alias in pool.map(claim, (OWNER, OTHER)) if alias]
    assert len(winners) == 1
    assert store.history(receipt) == [("assigned", winners[0], ASSIGNED.isoformat())]


@pytest.mark.parametrize("operation", ["INSERT ON handoff_events", "UPDATE ON corrections"])
def test_failed_confirmation_is_atomic(store, path, operation):
    receipt = store.report("au-01", "price", now=NOW)
    store.assign(receipt, OWNER, now=ASSIGNED)
    with closing(sqlite3.connect(path)) as db:
        db.execute(f"""CREATE TRIGGER fail_write BEFORE {operation}
                       BEGIN SELECT RAISE(ABORT, 'simulated failure'); END""")
    with pytest.raises(sqlite3.IntegrityError, match="simulated failure"):
        store.resolve(receipt, OWNER, now=RESOLVED)
    assert store.history(receipt) == [("assigned", OWNER, ASSIGNED.isoformat())]
    assert store.visible_ids(now=RESOLVED) == list(LISTINGS)
