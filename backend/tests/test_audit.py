from datetime import timedelta

import pytest
from test_catalog import AGE, EVENT, LIB, NOW

from audit import Audit, audit_snapshot
from catalog import Issue, record


def reviewed(row):
    return dict(
        snapshot=row.copy(),
        fields={
            key: row["rights_ref"]
            for key in row.keys()
            - {"id", "source", "rights_ref", "rights_basis", "checked", "expires"}
        },
        reviewed=NOW,
        until=NOW + AGE,
        withdrawn=False,
        **({"cancellation_url": "https://example.org/schedule"} if row["market"] == "au" else {}),
    )


def audit(rows, reviews):
    return audit_snapshot(iter(rows), reviews, now=NOW, max_age=AGE)


def test_unknown_monthly_access_preserves_legacy_review_coverage():
    row = LIB | dict(monthly_access=None)
    review = reviewed(LIB)
    assert audit([row], {"in-1": review}) == Audit((1,), ())
    assert not audit([row], {"in-1": reviewed(row)}).matched_rows
    del review["fields"]["price_minor"]
    assert not audit([row], {"in-1": review}).matched_rows


def test_sold_out_occurrence_does_not_hide_later_dates():
    closed = EVENT | dict(status="sold_out")
    later = EVENT | dict(
        id="au-2", starts="2027-01-10T12:00:00+11:00", ends="2027-01-10T14:00:00+11:00"
    )
    reviews = {"au-1": reviewed(closed), "au-2": reviewed(later)}
    assert audit([closed, later], reviews) == Audit((2,), (Issue(1, "event unavailable"),))
    assert not audit([EVENT], reviews).matched_rows
    assert not audit([closed | dict(starts=None), later], reviews).matched_rows
    copy = EVENT | dict(id="au-3")
    reviews["au-3"] = reviewed(copy)
    for rows in ([closed, copy], [copy, closed]):
        assert audit(rows, reviews) == Audit(
            (), tuple(Issue(i, "duplicate or conflict") for i in (1, 2))
        )


@pytest.mark.parametrize("fraction", ["001", "0000001"])
def test_fractional_cancellation_blocks_reviewed_occurrence_in_both_orders(fraction):
    cancellation = EVENT | dict(
        id="au-2", status="cancelled", starts=f"2027-01-09T12:00:00.{fraction}+11:00"
    )
    reviews = {"au-1": reviewed(EVENT)}
    assert audit([EVENT, cancellation], reviews) == Audit(
        (), (Issue(1, "duplicate or conflict"), Issue(2, "invalid or incomplete"))
    )
    assert audit([cancellation, EVENT], reviews) == Audit(
        (), (Issue(1, "invalid or incomplete"), Issue(2, "duplicate or conflict"))
    )


@pytest.mark.parametrize("field", ["starts", "ends"])
@pytest.mark.parametrize("fraction", ["001", "0000001"])
def test_fractional_event_times_fail_even_with_matching_evidence(field, fraction):
    row = EVENT | {field: EVENT[field].replace("+11:00", f".{fraction}+11:00")}
    assert audit([row], {"au-1": reviewed(row)}) == Audit((), (Issue(1, "invalid or incomplete"),))


@pytest.mark.parametrize("access", ["full", {"slot": "8 hours per day"}])
def test_monthly_access_needs_matching_evidence(access):
    row = LIB | dict(monthly_access=access, price_minor=95000)
    review = reviewed(row)
    reviews = {"in-1": review}
    assert audit([record.validate_python(row)], reviews) == Audit((1,), ())
    assert not audit([row | dict(monthly_access={"slot": "Evenings"})], reviews).matched_rows
    assert not audit([row, LIB | dict(id="in-2")], reviews).matched_rows
    assert not audit([row], {"in-1": reviewed(LIB | dict(price_minor=95000))}).matched_rows
    del review["fields"]["monthly_access"]
    assert not audit([row], reviews).matched_rows


def test_row_positions_survive_screening_and_review_failures():
    expired = LIB | dict(id="in-2", name="Other venue", expires=NOW)
    rows = [None, LIB, expired, record.validate_python(EVENT), {}]
    result = audit(rows, {"au-1": reviewed(EVENT)})
    assert result == Audit(
        (4,),
        (
            Issue(1, "invalid or incomplete"),
            Issue(2, "review missing or inconsistent"),
            Issue(3, "outside freshness window"),
            Issue(5, "invalid or incomplete"),
        ),
    )
    assert audit([], {}) == Audit((), ())


def test_shared_evidence_reference_never_substitutes_for_another_row():
    reviews = {"in-1": reviewed(LIB), "au-1": reviewed(EVENT)}
    assert audit([EVENT, LIB], reviews) == Audit((1, 2), ())
    assert not audit([LIB], {"au-1": reviewed(LIB)}).matched_rows
    assert not audit([EVENT], {"au-1": reviewed(LIB)}).matched_rows
    assert not audit([LIB | dict(price_minor=0)], reviews).matched_rows


@pytest.mark.parametrize("row", [LIB, EVENT])
@pytest.mark.parametrize(
    "source",
    [
        b"https://example.org/venue",
        "https:example.org/venue",
        "https:///example.org/venue",
        "https://exam\tple.org/venue",
    ],
)
def test_invalid_source_cannot_match_clean_evidence_but_still_blocks_duplicates(row, source):
    reviews = {row["id"]: reviewed(row)}
    assert audit([row], reviews) == Audit((1,), ())
    invalid = row | dict(source=source)
    assert audit([invalid], reviews) == Audit((), (Issue(1, "invalid or incomplete"),))

    # Exercise ID and occurrence conflicts independently, in both input orders.
    for duplicate in (invalid | dict(name="Other venue"), invalid | dict(id="other-2")):
        assert audit([row, duplicate], reviews) == Audit(
            (), (Issue(1, "duplicate or conflict"), Issue(2, "invalid or incomplete"))
        )
        assert audit([duplicate, row], reviews) == Audit(
            (), (Issue(1, "invalid or incomplete"), Issue(2, "duplicate or conflict"))
        )


@pytest.mark.parametrize("selector", ["\ufe0f", "\U000e0100"])
@pytest.mark.parametrize(
    ("row", "field"),
    [(LIB, "name"), (LIB, "locality"), (EVENT, "name"), (EVENT, "locality"), (EVENT, "venue")],
)
def test_variation_selectors_do_not_hide_identity_conflicts(row, field, selector):
    text = row[field]
    duplicate = row | {"id": "other-2", field: text[:1] + selector + text[1:]}
    reviews = {row["id"]: reviewed(row)}
    expected = Audit((), (Issue(1, "duplicate or conflict"), Issue(2, "duplicate or conflict")))
    assert audit([row, duplicate], reviews) == expected
    assert audit([duplicate, row], reviews) == expected


def test_unreviewed_conflicts_still_block_reviewed_copies():
    cancellation = EVENT | dict(id="au-2", status="cancelled")
    del cancellation["starts"]
    duplicate = LIB | dict(id="in-2", locality="Rajendra Nagar")
    report = audit(
        [LIB, cancellation, EVENT, duplicate],
        {"in-1": reviewed(LIB), "au-1": reviewed(EVENT)},
    )
    assert not report.matched_rows
    assert [issue.row for issue in report.issues] == [1, 2, 3, 4]
    assert report.issues[2].reason == "duplicate or conflict"


def test_bad_review_does_not_expose_material_or_hide_other_rows():
    private = reviewed(LIB) | dict(unexpected="private-marker")
    result = audit([LIB, EVENT], {"in-1": private, "au-1": reviewed(EVENT)})
    assert result == Audit((2,), (Issue(1, "review missing or inconsistent"),))
    with pytest.raises(ValueError):
        audit([LIB], [private])
    with pytest.raises(ValueError):
        audit_snapshot([LIB], {}, now=NOW, max_age=timedelta(0))
