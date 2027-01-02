from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from test_catalog import EVENT, LIB, NOW

from catalog import record
from reviews import matches_review


def evidence(raw):
    fields = {"name", "market", "locality", "kind", "price_minor", "currency", "unit"}
    review = dict(snapshot=raw.copy(), reviewed=NOW, until=NOW + timedelta(days=1), withdrawn=False)
    if raw["kind"] == "event":
        fields.update({"venue", "organiser", "starts", "ends", "status"})
        review["cancellation_url"] = "https://example.org/changes"
    else:
        fields.add("hours")
    review["fields"] = dict.fromkeys(fields, raw["rights_ref"])
    return review


@pytest.mark.parametrize("raw", [LIB, EVENT])
def test_complete_canonical_review(raw):
    item = record.validate_python(raw)
    review = evidence(raw)
    assert matches_review(item, review, now=NOW) is True
    review["snapshot"]["name"] = "  " + raw["name"] + " "
    review["snapshot"]["checked"] = item.checked
    assert matches_review(item, review, now=NOW) is True


@pytest.mark.parametrize("raw", [LIB, EVENT])
def test_review_and_coverage_are_exact(raw):
    item = record.validate_python(raw)
    review = evidence(raw)
    for key in review:
        partial = review.copy()
        del partial[key]
        assert matches_review(item, partial, now=NOW) is False
    fields = review["fields"]
    for key in fields:
        partial = fields.copy()
        del partial[key]
        assert matches_review(item, review | dict(fields=partial), now=NOW) is False
        for invalid in ("evidence:other", item.rights_ref + " ", None, [item.rights_ref]):
            wrong = fields | {key: invalid}
            assert matches_review(item, review | dict(fields=wrong), now=NOW) is False
    for key in (raw.keys() - fields.keys()) | {"other"}:
        extra = fields | {key: item.rights_ref}
        assert matches_review(item, review | dict(fields=extra), now=NOW) is False


@pytest.mark.parametrize(
    "change",
    [
        dict(id="au-2"),
        dict(id=b"au-1"),
        dict(source=b"https://example.org/venue"),
        dict(source="https://example.org/new"),
        dict(rights_ref="evidence:new"),
        dict(rights_basis="own_research"),
        dict(checked="2027-01-03T13:00:00Z"),
        dict(expires="2027-01-20T13:00:00Z"),
        dict(price_minor=100),
        dict(price_minor=False),
        dict(status="cancelled"),
        dict(organiser="Other example"),
        dict(starts="2027-01-09T13:00:00+11:00"),
        dict(unit="group"),
        dict(extra="fictional"),
    ],
)
def test_changed_or_invalid_snapshot(change):
    item = record.validate_python(EVENT)
    review = evidence(EVENT)
    review["snapshot"].update(change)
    assert matches_review(item, review, now=NOW) is False


@pytest.mark.parametrize(
    "url",
    [
        "https:example.org/venue",
        "https:/example.org/venue",
        "https:///example.org/venue",
        "https://exam\tple.org/venue",
        "https://example.org/ve\nnue",
        "https://example.org\\venue",
        "https://@example.org/venue",
        "https://example.org/venue ",
    ],
)
def test_malformed_review_urls_cannot_be_repaired_into_a_match(url):
    for raw in (LIB, EVENT):
        item = record.validate_python(raw)
        review = evidence(raw)
        review["snapshot"]["source"] = url
        assert not matches_review(item, review, now=NOW)

    # Check the cancellation URL independently with an unchanged snapshot.
    event = record.validate_python(EVENT)
    assert not matches_review(event, evidence(EVENT) | dict(cancellation_url=url), now=NOW)


def test_review_urls_allow_escaped_spaces_ports_and_at_signs_outside_authority():
    raw = EVENT | dict(source="https://example.org:8443/study%20hall?session=a@b")
    review = evidence(raw) | dict(cancellation_url="https://example.org:8443/new%20dates?id=a@b")
    assert matches_review(record.validate_python(raw), review, now=NOW)


def test_review_window_in_utc():
    item = record.validate_python(LIB)
    review = evidence(LIB)
    tick = timedelta(microseconds=1)
    assert matches_review(item, review | dict(reviewed=item.checked), now=NOW)
    assert not matches_review(item, review | dict(reviewed=item.checked - tick), now=NOW)
    assert not matches_review(item, review | dict(reviewed=NOW + tick), now=NOW)
    assert not matches_review(item, review | dict(until=NOW), now=NOW)
    assert matches_review(item, review | dict(until=NOW + tick), now=NOW)
    review["reviewed"] = "2027-01-04T05:30:00+05:30"
    review["until"] = "2027-01-04T11:00:01+11:00"
    assert matches_review(item, review, now=NOW)
    assert not matches_review(item, review, now=NOW + timedelta(seconds=1))
    for invalid in (NOW.replace(tzinfo=None), None, NOW.isoformat()):
        assert matches_review(item, review, now=invalid) is False


def test_review_end_distinguishes_repeated_sydney_hour():
    first = datetime(2027, 4, 4, 2, 30, tzinfo=ZoneInfo("Australia/Sydney"))
    second = first.replace(fold=1)
    raw = LIB | dict(checked="2027-04-03T10:00:00Z", expires="2027-04-05T00:00:00Z")
    item = record.validate_python(raw)
    review = evidence(raw) | dict(reviewed=first, until=second)
    assert matches_review(item, review, now=first)
    assert not matches_review(item, review, now=second)


def test_cancellation_url_only_for_events():
    event = record.validate_python(EVENT)
    review = evidence(EVENT)
    url = "http://example.org/updates"
    assert matches_review(event, review | dict(cancellation_url=url), now=NOW)
    library = record.validate_python(LIB)
    for invalid in (url, None):
        assert not matches_review(library, evidence(LIB) | dict(cancellation_url=invalid), now=NOW)
    for invalid in (
        None,
        "",
        "ftp://example.org",
        "https:/example.org",
        "/updates",
        "https://demo@example.org/",
        "https://@example.org/",
        "https://[broken",
    ):
        assert matches_review(event, review | dict(cancellation_url=invalid), now=NOW) is False


def test_bad_evidence_is_silent_and_fails_closed(capsys, caplog):
    item = record.validate_python(LIB)
    review = evidence(LIB)
    marker = "fictional-private-marker"
    for invalid in (None, [], marker, item, {}):
        assert matches_review(item, invalid, now=NOW) is False
    for change in (
        dict(extra=marker),
        dict(snapshot=item),
        dict(snapshot=[]),
        dict(fields=[]),
        dict(snapshot=LIB | dict(source=marker)),
        dict(withdrawn=True),
        dict(withdrawn=0),
        dict(withdrawn="false"),
        dict(withdrawn=None),
        dict(reviewed=marker),
        dict(until=0),
        dict(reviewed=NOW.replace(tzinfo=None)),
        dict(until="2027-01-05"),
        dict(reviewed="0001-01-01T00:00:00+11:00"),
    ):
        assert matches_review(item, review | change, now=NOW) is False
    out, err = capsys.readouterr()
    assert marker not in out + err + caplog.text
