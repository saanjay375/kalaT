"""Loopback-only preview of one built catalogue. Restart after rebuilding."""

import argparse
import json
import os
import re
import sqlite3
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, TypeAdapter, field_validator

from corrections import CorrectionStore, _cutoff, _utc


def _display_text(value: str) -> str:
    if not re.search(r"[^\s\ufeff]", value) or re.search(r"https?:|www\.|@|[0-9]{7}", value, re.I):
        raise ValueError("Invalid display text")
    return value


Label = Annotated[str, AfterValidator(_display_text)]
Clock = Annotated[str, Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")]


class Fixture(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    name: Label = Field(pattern=r"^Demo \u00b7 [^\s\ufeff]")
    summary: Label
    features: list[Label] = Field(min_length=2, max_length=2)
    priceMinor: Annotated[int, Field(ge=0, le=2**53 - 1)] | None

    @field_validator("features")
    @classmethod
    def check_features(cls, values: list[str]) -> list[str]:
        # The client counts UTF-16 code units.
        if values[0] == values[1] or any(len(v.encode("utf-16-le")) > 40 for v in values):
            raise ValueError("Invalid fixture features")
        return values


class MonthlySlotFixture(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    slot: Label


class LibraryFixture(Fixture):
    id: str = Field(pattern=r"^in-[0-9]{2}$")
    area: Literal["Mukherjee Nagar", "Old Rajinder Nagar", "Rajinder Nagar"]
    market: Literal["in"]
    currency: Literal["INR"]
    unit: Literal["month"]
    open: Clock
    close: Clock
    monthlyAccess: Literal["full"] | MonthlySlotFixture | None = None


class EventFixture(Fixture):
    id: str = Field(pattern=r"^au-[0-9]{2}$")
    area: Literal["Blacktown", "Harris Park", "Parramatta", "Westmead"]
    market: Literal["au"]
    currency: Literal["AUD"]
    unit: Literal["person"]
    starts: str
    ends: str


def _fixtures(dist: Path, listings: dict) -> list[Fixture] | None:
    """Validate the complete build once. Never mix a partial export with the expiry index."""
    try:
        items = TypeAdapter(list[LibraryFixture | EventFixture]).validate_json(
            (dist / "fixtures.json").read_bytes()
        )
        if len(items) != len(listings) or {item.id for item in items} != listings.keys():
            return None
        for item in items:
            if isinstance(item, EventFixture):
                timing = listings[item.id]
                if not isinstance(timing, dict) or item.ends != timing.get("ends"):
                    return None
                if _cutoff(item.ends) <= _cutoff(item.starts):
                    return None
                for point in (item.starts, item.ends):
                    local = _cutoff(point).astimezone(ZoneInfo("Australia/Sydney"))
                    if local.isoformat(timespec="seconds") != point:
                        return None
        return items
    except (OSError, ValueError, OverflowError):
        return None


class Report(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    listing_id: str
    category: str


def utc_now() -> datetime:
    return datetime.now(UTC)


def create_app(dist: Path, db: Path, clock: Callable[[], datetime] = utc_now) -> FastAPI:
    if db.resolve().is_relative_to(dist.resolve()):
        raise ValueError("Database must be outside the web directory")
    listings = json.loads((dist / "listings.json").read_text(encoding="utf-8"))
    if not isinstance(listings, dict) or not all(isinstance(v, dict) for v in listings.values()):
        raise ValueError("Invalid listing metadata")
    fixtures = _fixtures(dist, listings)
    disabled = os.environ.get("CITYTAU_DISABLED_MARKET")
    if disabled not in (None, "in", "au"):
        raise ValueError("CITYTAU_DISABLED_MARKET must be unset, in or au")
    # Filter once so reads and submission checks share the same active catalogue.
    if any(not key.startswith(("in-", "au-")) for key in listings):
        raise ValueError("Expected in- or au- listing IDs")
    if disabled:
        listings = {
            key: value for key, value in listings.items() if not key.startswith(disabled + "-")
        }
    store = CorrectionStore(db, listings)
    app = FastAPI(openapi_url=None, redirect_slashes=False)

    @app.middleware("http")
    async def local_only(request: Request, call_next):
        host = request.headers.get("host", "")
        if (
            not request.client
            or request.client.host not in {"127.0.0.1", "::1"}
            or not re.fullmatch(r"(127\.0\.0\.1|localhost)(:[0-9]{1,5})?", host)
        ):
            response = JSONResponse({"detail": "Local access only"}, status_code=403)
        elif request.method == "POST" and request.headers.get("origin") != f"http://{host}":
            response = JSONResponse({"detail": "Invalid origin"}, status_code=403)
        elif request.method == "POST" and (
            request.headers.get("content-type", "").split(";")[0].strip().lower()
            != "application/json"
        ):
            response = JSONResponse({"detail": "JSON required"}, status_code=415)
        else:
            response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Robots-Tag"] = "noindex, nofollow"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.exception_handler(RequestValidationError)
    async def bad_report(request, exc):
        return JSONResponse({"detail": "Invalid report"}, status_code=422)

    @app.exception_handler(sqlite3.Error)
    async def storage_unavailable(request, exc):
        return JSONResponse({"detail": "Catalogue unavailable"}, status_code=503)

    @app.get("/api/available")
    def available():
        return {"ids": store.visible_ids(now=clock())}

    @app.get("/api/catalogue/{market}")
    def catalogue(market: str, response: Response):
        if market not in ("in", "au"):
            raise HTTPException(404, "Unknown market")
        if fixtures is None:
            raise HTTPException(503, "Catalogue unavailable")
        now = _utc(clock())
        visible = store.visible_cutoffs(now=now)
        rows = [item for item in fixtures if item.market == market and item.id in visible]
        if rows:
            remaining = min(visible[item.id] for item in rows) - now
            response.headers["X-CityTau-Refresh-Ms"] = str(remaining // timedelta(milliseconds=1))
        return {"items": [item.model_dump(exclude_unset=True) for item in rows]}

    @app.post("/api/reports")
    def submit(report: Report):
        try:
            receipt = store.report(report.listing_id, report.category, now=clock())
        except LookupError as exc:
            raise HTTPException(404, "Listing unavailable") from exc
        except ValueError as exc:
            raise HTTPException(422, "Invalid report") from exc
        return {"reference": receipt}

    market_pages = {
        "/in": dist / "in.html",
        "/in/": dist / "in.html",
        "/au": dist / "au.html",
        "/au/": dist / "au.html",
    }

    @app.get("/")
    @app.get("/au")
    @app.get("/in")
    @app.get("/au/{path:path}")
    @app.get("/in/{path:path}")
    def index(request: Request):
        path = request.scope["path"]
        page = market_pages.get(path)
        status = 200 if path == "/" or page is not None else 404
        if page is None or not page.is_file():
            page = dist / "index.html"
        return FileResponse(page, status_code=status)

    app.mount("/assets", StaticFiles(directory=dist / "assets"))
    return app


def main(argv: list[str] | None = None) -> None:
    """Serve the preview without writing visitor request URLs to access logs."""
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("--init-db", action="store_true", help="Create a private queue and exit")
    args = parser.parse_args(argv)
    build = Path(__file__).resolve().parents[1] / "frontend" / "dist"
    database = Path.home() / ".citytau" / "reports.sqlite"
    if args.init_db:
        try:
            CorrectionStore.initialize(database)
        except FileExistsError:
            raise SystemExit("Private queue already exists. No changes made.") from None
        except (OSError, ValueError, sqlite3.Error):
            raise SystemExit("Unable to initialize the private queue. Check storage.") from None
        return
    try:
        app = create_app(build, database)
    except sqlite3.Error:
        raise SystemExit(
            "Cannot open the private queue. Check access or restore the original backup. "
            "Only for first-time setup, run npm run preview -- --init-db."
        ) from None
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=8000,
        proxy_headers=False,
        access_log=False,
    )


if __name__ == "__main__":
    main()
