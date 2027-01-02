from datetime import UTC, datetime, timedelta

import pytest
from pydantic import HttpUrl, ValidationError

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


@pytest.mark.parametrize("row", [LIB, EVENT])
def test_record_rejects_byte_sources_but_accepts_text_and_model_dumps(row):
    source = row["source"]
    with pytest.raises(ValidationError):
        record.validate_python(row | {"source": source.encode("utf-8")})

    item = record.validate_python(row)
    assert item.source == HttpUrl(source)
    assert record.validate_python(row | {"source": HttpUrl(source)}) == item
    assert record.validate_python(item.model_dump()) == item
    assert record.validate_python(item.model_dump(mode="json")) == item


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
        dict(source="https://fixture@example.org"),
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


@pytest.mark.parametrize(
    "change",
    [
        dict(unit="day", monthly_access="full"),
        dict(unit="shift", monthly_access={"slot": "Morning"}),
        dict(monthly_access={"slot": " "}),
        dict(monthly_access={"slot": "Morning", "full": True}),
        dict(monthly_access="slot"),
    ],
)
def test_invalid_monthly_access(change):
    assert run(LIB | change) == ([], [Issue(1, "invalid or incomplete")])


def test_invalid_duplicate_suppresses_same_id():
    assert not run(LIB, {"id": "in-1"})[0]


@pytest.mark.parametrize("row", [LIB, EVENT])
def test_invalid_bytearray_id_suppresses_same_id_in_either_order(row):
    other = row | dict(id=bytearray(row["id"], "utf8"), name="Different Hall")
    invalid = "invalid or incomplete"
    conflict = "duplicate or conflict"
    assert run(row, other) == ([], [Issue(1, conflict), Issue(2, invalid)])
    assert run(other, row) == ([], [Issue(1, invalid), Issue(2, conflict)])


@pytest.mark.parametrize(
    ("area", "alias"),
    [
        ("Rajinder Nagar", "Rajinder-Nagar"),
        ("Rajinder Nagar", "RAJENDRA-NAGAR"),
        ("ORN", "Old-Rajender-Nagar"),
        ("Mukherjee Nagar", "Mukherjee-Nagar"),
        ("Mukherjee Nagar", "Mukherji-Nagar"),
    ],
)
def test_known_hyphenated_delhi_aliases_conflict_in_either_order(area, alias):
    original = LIB | dict(locality=area)
    other = LIB | dict(id="in-2", locality=alias)
    for pair in ((original, other), (other, original)):
        assert run(*pair) == ([], [Issue(i, "duplicate or conflict") for i in (1, 2)])


def test_unknown_localities_and_venue_punctuation_stay_distinct():
    accepted, issues = run(
        LIB | dict(locality="Example Nagar"),
        LIB | dict(id="in-2", locality="Example-Nagar"),
        EVENT,
        EVENT | dict(id="au-2", venue="Example-Park"),
    )
    assert not issues
    assert [item.id for item in accepted] == ["in-1", "in-2", "au-1", "au-2"]


def test_cutoffs():
    assert not run(EVENT, now=datetime.fromisoformat(EVENT["ends"]))[0]
    assert not run(LIB, now=datetime.fromisoformat(LIB["checked"]) + AGE)[0]
    assert not run(LIB | dict(expires=NOW.isoformat()))[0]


def test_recurring_event():
    next_day = EVENT | dict(
        id="au-2", starts="2027-01-10T12:00:00+11:00", ends="2027-01-10T14:00:00+11:00"
    )
    assert len(run(EVENT, next_day)[0]) == 2


def test_second_snapshot_refreshes_price_and_drops_unavailable_rows():
    library = LIB | dict(price_minor=99000)
    stale = LIB | dict(id="in-2", name="Example Annex", checked=NOW - AGE)
    expiring = LIB | dict(id="in-3", name="Example Room", expires=NOW)
    omitted = LIB | dict(id="in-4", name="Example Corner")
    first, issues = run(
        library, stale, expiring, EVENT, omitted, now=NOW - timedelta(microseconds=1)
    )
    assert not issues
    assert {x.id: x.price_minor for x in first} == {
        "in-1": 99000,
        "in-2": None,
        "in-3": None,
        "in-4": None,
        "au-1": 0,
    }

    updated = library | dict(price_minor=105000, checked=NOW)
    cancelled = EVENT | dict(status="cancelled", checked=NOW)
    added = LIB | dict(id="in-5", name="Example Desk", checked=NOW)
    second, issues = run(updated, stale, expiring, cancelled, added, now=NOW)
    assert {x.id: x.price_minor for x in second} == {"in-1": 105000, "in-5": None}
    assert issues == [
        Issue(2, "outside freshness window"),
        Issue(3, "outside freshness window"),
        Issue(4, "event unavailable"),
    ]


@pytest.mark.parametrize("field", ["starts", "ends"])
def test_event_precision_does_not_change_freshness_clocks(field):
    point = datetime.fromisoformat(EVENT[field])
    assert not run(EVENT | {field: point.replace(microsecond=1)})[0]
    expiry = NOW + timedelta(microseconds=1)
    row = EVENT | {field: point.isoformat(timespec="milliseconds"), "expires": expiry}
    accepted, issues = run(row)
    assert not issues and accepted[0].expires == expiry
    assert run(row, now=expiry) == ([], [Issue(1, "outside freshness window")])


def test_sydney_repeated_hour_ends_at_second_occurrence():
    rollback = datetime(2027, 4, 3, 16, tzinfo=UTC)
    event = EVENT | dict(
        checked=rollback - timedelta(days=1),
        expires=rollback + timedelta(days=1),
        starts="2027-04-04T02:30:00+11:00",
        ends="2027-04-04T02:30:00+10:00",
    )
    end = rollback + timedelta(minutes=30)
    assert len(run(event, now=end - timedelta(microseconds=1))[0]) == 1
    assert run(event, now=end) == ([], [Issue(1, "event unavailable")])


def test_sydney_skipped_hour_rejects_both_offsets():
    jump = datetime(2027, 10, 2, 16, tzinfo=UTC)
    event = EVENT | dict(
        checked=jump - timedelta(days=1),
        expires=jump + timedelta(days=1),
        starts="2027-10-03T01:30:00+10:00",
        ends="2027-10-03T03:30:00+11:00",
    )
    assert len(run(event, now=jump)[0]) == 1
    for offset in ("+10:00", "+11:00"):
        skipped = event | dict(starts="2027-10-03T02:00:00" + offset)
        assert run(skipped, now=jump) == ([], [Issue(1, "invalid or incomplete")])
