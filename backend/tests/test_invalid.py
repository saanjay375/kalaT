import pytest
from test_catalog import EVENT, LIB, run

from catalog import record


def test_incomplete_cancellation():
    cancellation = EVENT | dict(id="au-2", status="cancelled")
    del cancellation["rights_ref"]
    assert not run(EVENT, cancellation)[0]


@pytest.mark.parametrize("id_value", [b"au-1", "au-1"])
def test_rescheduled_collision(id_value):
    assert not run(record.validate_python(EVENT), EVENT | dict(id=id_value, name="Changed"))[0]


@pytest.mark.parametrize(
    "bad",
    [
        dict(rights_ref="\u200b"),
        dict(checked=1798977600),
        dict(checked="1798977600"),
        dict(checked="0001-01-01T00:00:00+11:00"),
        dict(expires="9999-12-31T23:59:59-11:00"),
    ],
)
def test_invalid_row_does_not_stop_batch(bad):
    accepted, errors = run(EVENT | bad, LIB)
    assert len(errors) == 1 and [x.id for x in accepted] == ["in-1"]


@pytest.mark.parametrize(
    "change",
    [dict(name="Example\u200b Hall"), dict(venue=None), dict(starts="2027-01-09T12:00:00+10:00")],
)
def test_unresolved_cancellation(change):
    cancellation = EVENT | dict(id="au-2", status="cancelled") | change
    assert not run(EVENT, cancellation)[0]


def test_unresolved_rights():
    assert not run(LIB | dict(rights_ref="unknown"))[0]


@pytest.mark.parametrize(
    "left,right",
    [
        ("Old Rajender Nagar", "ORN"),
        ("Rajender Nagar", "Rajinder Nagar"),
        ("Mukerjee Nagar", "Mukherjee Nagar"),
    ],
)
def test_alternative_spellings(left, right):
    assert not run(LIB | dict(locality=left), LIB | dict(id="in-2", locality=right))[0]


def test_neighbourhood_alias():
    assert not run(LIB, LIB | dict(id="in-2", locality="Rajendra Nagar"))[0]
    assert len(run(LIB, LIB | dict(id="in-2", locality="ORN"))[0]) == 2
