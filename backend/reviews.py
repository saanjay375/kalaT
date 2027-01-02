"""Offline evidence matching for screened candidates. Never fetch review URLs."""

from datetime import UTC, datetime
from urllib.parse import urlsplit

from pydantic import HttpUrl, TypeAdapter

import catalog

_METADATA = {"id", "source", "rights_ref", "rights_basis", "checked", "expires"}
_REQUIRED = {"snapshot", "fields", "reviewed", "until", "withdrawn"}
_INSTANT = TypeAdapter(catalog.Instant)


def _cancellation_url(value: object) -> bool:
    if type(value) is not str or "\\" in value or any(c.isspace() for c in value):
        return False
    # Require an explicit authority before URL normalisation can repair missing slashes.
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.hostname or "@" in parts.netloc:
        return False
    url = HttpUrl(value)
    return url.username is None and url.password is None


def matches_review(item: catalog.Library | catalog.Event, review: object, *, now: datetime) -> bool:
    """Check snapshot, field coverage and review validity without returning private inputs."""
    if type(review) is not dict or not isinstance(item, catalog.Library | catalog.Event):
        return False
    try:
        event = isinstance(item, catalog.Event)
        required = _REQUIRED | {"cancellation_url"} if event else _REQUIRED
        if review.keys() != required or review["withdrawn"] is not False:
            return False
        if event and not _cancellation_url(review["cancellation_url"]):
            return False

        snapshot, fields = review["snapshot"], review["fields"]
        if type(snapshot) is not dict or type(fields) is not dict:
            return False
        # Match the screening requirement for textual IDs. Do not silently
        # decode byte strings in a review or its source URL.
        if not isinstance(snapshot.get("id"), str) or not isinstance(
            snapshot.get("source"), str | HttpUrl
        ):
            return False
        candidate = catalog.record.validate_python(snapshot)
        canonical = item.model_dump(mode="json")
        if candidate.model_dump(mode="json") != canonical:
            return False
        required_fields = canonical.keys() - _METADATA
        if isinstance(item, catalog.Library) and item.monthly_access is None:
            required_fields.remove("monthly_access")
        if fields.keys() != required_fields:
            return False
        if any(type(ref) is not str or ref != item.rights_ref for ref in fields.values()):
            return False

        if not isinstance(now, datetime) or now.utcoffset() is None:
            return False
        reviewed = _INSTANT.validate_python(review["reviewed"]).astimezone(UTC)
        until = _INSTANT.validate_python(review["until"]).astimezone(UTC)
        return item.checked.astimezone(UTC) <= reviewed <= now.astimezone(UTC) < until
    except (ValueError, TypeError, OverflowError):
        return False
