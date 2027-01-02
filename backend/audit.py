"""Compare an offline snapshot with its private reviews. No publication decisions."""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta

from catalog import Issue, screen
from reviews import matches_review


@dataclass(frozen=True)
class Audit:
    matched_rows: tuple[int, ...]
    issues: tuple[Issue, ...]


def audit_snapshot(
    rows: Iterable[object],
    reviews_by_id: dict[str, object],
    *,
    now: datetime,
    max_age: timedelta,
) -> Audit:
    """Report one outcome per input row without returning source or review material."""
    if not isinstance(reviews_by_id, dict):
        raise ValueError("Expected a review dictionary keyed by listing ID")

    # Always screen the full input first. Dropping an unreviewed cancellation or
    # duplicate beforehand would make the surviving copy look current.
    candidates, issues = screen(rows, now=now, max_age=max_age)
    excluded = {issue.row for issue in issues}
    positions = range(1, len(candidates) + len(issues) + 1)
    remaining = (row for row in positions if row not in excluded)
    matched = []
    for row, item in zip(remaining, candidates, strict=True):
        if matches_review(item, reviews_by_id.get(item.id), now=now):
            matched.append(row)
        else:
            issues.append(Issue(row, "review missing or inconsistent"))
    return Audit(tuple(matched), tuple(sorted(issues, key=lambda issue: issue.row)))
