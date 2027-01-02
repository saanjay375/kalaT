"""Loopback-only preview of one built catalogue. Restart after rebuilding."""

import json
import os
import re
import sqlite3
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict

from corrections import CorrectionStore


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
    db.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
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
        page = market_pages.get(request.scope["path"])
        if page is None or not page.is_file():
            page = dist / "index.html"
        return FileResponse(page)

    app.mount("/assets", StaticFiles(directory=dist / "assets"))
    return app


def main() -> None:
    """Serve the preview without writing visitor request URLs to access logs."""
    build = Path(__file__).resolve().parents[1] / "frontend" / "dist"
    database = Path.home() / ".citytau" / "reports.sqlite"
    uvicorn.run(
        create_app(build, database),
        host="127.0.0.1",
        port=8000,
        proxy_headers=False,
        access_log=False,
    )


if __name__ == "__main__":
    main()
