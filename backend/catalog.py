"""Offline candidate screening. Passing screening never authorises publication."""

import re
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal, Self
from unicodedata import category, normalize
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    HttpUrl,
    StringConstraints,
    TypeAdapter,
    field_validator,
    model_validator,
)


def visible(value: str) -> str:
    if not any(c.isalnum() for c in value):
        raise ValueError("empty label")
    return value


def timestamp(value: object) -> object:
    if isinstance(value, datetime) or (isinstance(value, str) and "T" in value):
        return value
    raise ValueError("ISO date and time with offset required")


Instant = Annotated[AwareDatetime, BeforeValidator(timestamp)]


def whole_second(value: object) -> object:
    # Inspect text before conversion can truncate sub-microsecond digits.
    if (isinstance(value, datetime) and value.microsecond) or (
        isinstance(value, str) and re.search(r"[.,][0-9]*[1-9]", value)
    ):
        raise ValueError("event times require whole seconds")
    return value


EventTime = Annotated[Instant, BeforeValidator(whole_second)]
Text = Annotated[
    str,
    StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=200),
    AfterValidator(visible),
]
Money = Annotated[int, Field(strict=True, ge=0)]


def evidence_url(value: str) -> HttpUrl:
    """Check the submitted address before the URL parser can repair it."""
    if "\\" in value or any(c.isspace() or category(c) == "Cc" for c in value):
        raise ValueError("invalid evidence address")
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.hostname or "@" in parts.netloc:
        raise ValueError("expected an explicit HTTP(S) source without user information")
    return HttpUrl(value)


class Candidate(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    id: Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9-]{1,63}$")]
    name: Text
    locality: Text
    source: HttpUrl
    checked: Instant
    expires: Instant
    price_minor: Money | None
    # References point to private evidence covering the complete set of supplied fields.
    rights_ref: Annotated[Text, Field(pattern=r"^evidence:[a-z0-9][a-z0-9-]+$")]
    rights_basis: Literal["owner_permission", "open_licence", "own_research"]

    @field_validator("source", mode="before")
    @classmethod
    def textual_source(cls, value: object) -> HttpUrl:
        # Check both candidates and review snapshots before URL coercion.
        if isinstance(value, HttpUrl):
            return value
        if not isinstance(value, str):
            raise ValueError("expected a textual source URL")
        return evidence_url(value)

    @model_validator(mode="after")
    def consistent(self) -> Self:
        if self.expires.astimezone(UTC) <= self.checked.astimezone(UTC):
            raise ValueError("invalid review window")
        if self.source.username or self.source.password:
            raise ValueError("source must not contain credentials")
        return self


class MonthlySlot(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    slot: Text


class Library(Candidate):
    kind: Literal["library"]
    market: Literal["in"]
    currency: Literal["INR"]
    unit: Literal["day", "month", "shift"]
    hours: Text
    monthly_access: Literal["full"] | MonthlySlot | None = None

    @model_validator(mode="after")
    def valid_access(self) -> Self:
        if self.monthly_access is not None and self.unit != "month":
            raise ValueError("monthly access requires monthly billing")
        return self


class Event(Candidate):
    kind: Literal["event"]
    market: Literal["au"]
    currency: Literal["AUD"]
    unit: Literal["person", "group"]
    venue: Text
    organiser: Text
    starts: EventTime
    ends: EventTime
    status: Literal["scheduled", "cancelled", "disputed", "sold_out"]

    @model_validator(mode="after")
    def valid_event(self) -> Self:
        if self.ends.astimezone(UTC) <= self.starts.astimezone(UTC):
            raise ValueError("event must have positive duration")
        for point in (self.starts, self.ends):
            local = point.astimezone(UTC).astimezone(ZoneInfo("Australia/Sydney"))
            if point.utcoffset() != local.utcoffset():
                raise ValueError("use local Sydney offsets")
        return self


record = TypeAdapter(Annotated[Library | Event, Field(discriminator="kind")])


@dataclass(frozen=True)
class Issue:
    row: int
    reason: str


class Identity(BaseModel):
    market: Literal["in", "au"]
    locality: Text
    name: Text


class EventIdentity(Identity):
    venue: Text
    starts: EventTime


def key(item: Identity) -> tuple:
    def clean(value: str) -> str:
        # Variation selectors can change presentation without changing the label.
        # Compare without them, preserving the submitted text for review.
        visible_text = "".join(
            c
            for c in value
            if category(c) != "Cf"
            and not ("\ufe00" <= c <= "\ufe0f" or "\U000e0100" <= c <= "\U000e01ef")
        )
        return " ".join(normalize("NFKC", visible_text).casefold().split())

    area = clean(item.locality)
    if item.market == "in":
        aliases = {
            "rajinder nagar": "rajinder nagar",
            "old rajinder nagar": "old rajinder nagar",
            "mukherjee nagar": "mukherjee nagar",
            "rajendra nagar": "rajinder nagar",
            "old rajendra nagar": "old rajinder nagar",
            "orn": "old rajinder nagar",
            "rajender nagar": "rajinder nagar",
            "old rajender nagar": "old rajinder nagar",
            "mukerjee nagar": "mukherjee nagar",
            "mukherji nagar": "mukherjee nagar",
        }
        # Only recognise separators in known locality labels, never venue names.
        area = aliases.get(area.replace("-", " "), area)
    base = (item.market, area, clean(item.name))
    if isinstance(item, EventIdentity):
        return (*base, clean(item.venue), item.starts.astimezone(UTC))
    return base


def screen(rows: Iterable[object], *, now: datetime, max_age: timedelta):
    """Screen one complete snapshot, with 1-based quarantine row numbers."""
    if now.utcoffset() is None or max_age <= timedelta(0):
        raise ValueError("provide an aware clock and positive freshness window")
    now = now.astimezone(UTC)
    parsed = {}
    issues = []
    ids = Counter()
    identities = Counter()
    keys = {}
    unresolved = set()
    for row, raw in enumerate(rows, 1):
        if isinstance(raw, Candidate):
            raw = raw.model_dump()
        if not isinstance(raw, dict):
            issues.append(Issue(row, "invalid or incomplete"))
            continue
        identifier = raw.get("id")
        if isinstance(identifier, bytes | bytearray):
            identifier = identifier.decode("utf8", errors="replace")
        if isinstance(identifier, str):
            ids[identifier.strip()] += 1
        try:
            # Even an incomplete notice must suppress another copy of the occurrence.
            model = EventIdentity if raw.get("market") == "au" else Identity
            keys[row] = key(model.model_validate(raw))
            identities[keys[row]] += 1
            if not isinstance(raw.get("id"), str):
                raise ValueError("invalid id")
            parsed[row] = record.validate_python(raw)
        except (ValueError, OverflowError):
            # Broken notices may identify a series but not an occurrence.
            if raw.get("market") == "au" and raw.get("status") != "scheduled":
                try:
                    unresolved.add(key(Identity.model_validate(raw)))
                except ValueError:
                    pass
            issues.append(Issue(row, "invalid or incomplete"))
    accepted = []
    for row, item in parsed.items():
        if ids[item.id] > 1 or identities[keys[row]] > 1 or keys[row][:3] in unresolved:
            reason = "duplicate or conflict"
        elif now >= item.expires or not timedelta(0) <= now - item.checked < max_age:
            reason = "outside freshness window"
        elif isinstance(item, Event) and (item.ends <= now or item.status != "scheduled"):
            reason = "event unavailable"
        else:
            accepted.append(item)
            continue
        issues.append(Issue(row, reason))
    return accepted, sorted(issues, key=lambda issue: issue.row)
