from datetime import UTC, datetime, timedelta

import pytest

from catalog import Issue, record, screen

NOW = datetime(2027, 1, 4, tzinfo=UTC)
AGE = timedelta(days=7)
COMMON = dict(
    name="Example Hall",
    price_minor=None,
    source="https://example.org/venue",
    checked="2027-01-03T12:00:00Z",
    expires="2027-01-20T12:00:00Z",
    rights_ref="evidence:fictional-sample",
    rights_basis="owner_permission",
)
LIB = dict(
    COMMON,
    id="in-1",
    kind="library",
    market="in",
    currency="INR",
    unit="month",
    locality="Rajinder Nagar",
    hours="09:00–18:00",
)
EVENT = dict(
    COMMON,
    id="au-1",
    kind="event",
    market="au",
    currency="AUD",
    unit="person",
    locality="Parramatta",
    venue="Example Park",
    organiser="Example Club",
    price_minor=0,
    starts="2027-01-09T12:00:00+11:00",
    ends="2027-01-09T14:00:00+11:00",
    status="scheduled",
)


def run(*rows, now=NOW):
    return screen(rows, now=now, max_age=AGE)


def test_round_trip():
    accepted, issues = run(LIB, EVENT)
    assert not issues and len(accepted) == 2
    assert [x.price_minor for x in accepted] == [None, 0]
    for entry in accepted:
        assert record.validate_json(entry.model_dump_json()) == entry


@pytest.mark.parametrize(
    "change",
    [
        dict(price_minor=-1),
        dict(price_minor=True),
        dict(price_minor=10.2),
        dict(rights_ref="  "),
        dict(rights_basis="unknown"),
        dict(unit="month"),
        dict(currency="INR"),
        dict(locality=" "),
        dict(phone="private"),
        dict(source="https://user:pwd@example.org"),
        dict(checked="2027-01-01"),
        dict(starts=EVENT["ends"]),
        dict(ends="2027-01-09T14:00:00+10:00"),
        dict(status="cancelled"),
        dict(status="disputed"),
        dict(checked="2027-01-05T00:00:00Z"),
    ],
)
def test_quarantine(change):
    accepted, issues = run(EVENT | change)
    assert not accepted and len(issues) == 1


def test_no_partial_acceptance_on_conflict():
    accepted, issues = run(LIB, EVENT, LIB | dict(id="in-2", name="EXAMPLE   Hall", price_minor=12))
    assert [item.id for item in accepted] == ["au-1"]
    assert issues == [Issue(i, "duplicate or conflict") for i in (1, 3)]


def test_invalid_duplicate_suppresses_same_id():
    assert not run(LIB, {"id": "in-1"})[0]


def test_cutoffs():
    assert not run(EVENT, now=datetime.fromisoformat(EVENT["ends"]))[0]
    assert not run(LIB, now=datetime.fromisoformat(LIB["checked"]) + AGE)[0]
    assert not run(LIB | dict(expires=NOW.isoformat()))[0]


def test_recurring_event():
    next_day = EVENT | dict(
        id="au-2", starts="2027-01-10T12:00:00+11:00", ends="2027-01-10T14:00:00+11:00"
    )
    assert len(run(EVENT, next_day)[0]) == 2
