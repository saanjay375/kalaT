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
