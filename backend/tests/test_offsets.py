from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from test_catalog import EVENT, run

SYDNEY = ZoneInfo("Australia/Sydney")


def test_repeated_hour_is_two_distinct_instants():
    start = datetime(2027, 4, 4, 2, 30, tzinfo=SYDNEY)
    event = EVENT | dict(
        starts=start,
        ends=start.replace(fold=1),
        checked="2027-04-03T10:00:00Z",
        expires="2027-04-04T20:00:00Z",
    )
    assert run(event, now=datetime(2027, 4, 3, 16, tzinfo=UTC))[0]


def test_nonexistent_local_time():
    start = datetime(2027, 10, 3, 2, 30, tzinfo=SYDNEY)
    event = EVENT | dict(
        starts=start,
        ends=start + timedelta(hours=3),
        checked="2027-10-02T10:00:00Z",
        expires="2027-10-03T20:00:00Z",
    )
    assert not run(event, now=datetime(2027, 10, 2, 11, tzinfo=UTC))[0]
