import asyncio
import json
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock
from uuid import UUID

import httpx
import pytest

import preview
from corrections import CorrectionStore
from preview import create_app

NOW = datetime(2027, 1, 2, tzinfo=UTC)
LISTINGS = {"au-01": {"expires": (NOW + timedelta(hours=1)).isoformat()}}
ORIGIN = "http://127.0.0.1:8000"
HEADERS = {"origin": ORIGIN}
REPORT = {"listing_id": "au-01", "category": "price"}
REFRESH = "X-CityTau-Refresh-Ms"


@pytest.fixture
def dist(tmp_path):
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "assets" / "test.js").write_text("test")
    (root / "index.html").write_text("preview")
    (root / "listings.json").write_text(json.dumps(LISTINGS))
    return root


@pytest.fixture
def uninitialized(tmp_path):
    return tmp_path / "private" / "reports.sqlite"


@pytest.fixture
def database(uninitialized):
    CorrectionStore.initialize(uninitialized)
    return uninitialized


@pytest.fixture(autouse=True)
def clean_market(monkeypatch):
    monkeypatch.delenv("CITYTAU_DISABLED_MARKET", raising=False)


@pytest.fixture
def local_request(dist, database):
    return start_preview(dist, database)


def start_preview(dist, database, *, clock=None):
    instant = NOW
    app = create_app(dist, database, clock if clock is not None else lambda: instant)

    async def fetch(method, path, client="127.0.0.1", **kwargs):
        transport = httpx.ASGITransport(app=app, client=(client, 1234))
        async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as session:
            response = await session.request(method, path, **kwargs)
            assert response.headers["cache-control"] == "no-store"
            assert response.headers["x-robots-tag"] == "noindex, nofollow"
            assert response.headers["referrer-policy"] == "no-referrer"
            assert response.headers["x-frame-options"] == "DENY"
            assert response.headers["x-content-type-options"] == "nosniff"
            assert "set-cookie" not in response.headers
            return response

    def request(method, path="/api/reports", *, now=NOW, **kwargs):
        nonlocal instant
        instant = now
        return asyncio.run(fetch(method, path, **kwargs))

    return request


def test_preview_routes(local_request):
    for path in ["/", "/au", "/in", "/au/", "/in/"]:
        response = local_request("GET", path)
        assert response.status_code == 200
        assert response.text == "preview"
    assert local_request("GET", "/assets/test.js").text == "test"
    for path in ["/docs", "/openapi.json", "/listings.json", "/reports.sqlite", "/api/confirm"]:
        assert local_request("GET", path).status_code == 404
    assert local_request("GET").status_code == 405


def test_preview_never_serves_discovery_files(dist, database):
    for name in ("robots.txt", "sitemap.xml"):
        (dist / name).write_text("discovery-marker")
    request = start_preview(dist, database)
    for prefix in ("", "/in", "/au"):
        for name in ("robots.txt", "sitemap.xml"):
            response = request("GET", f"{prefix}/{name}")
            assert response.status_code == 404
            assert "discovery-marker" not in response.text


def test_market_pages_use_only_exact_routes(dist, database):
    (dist / "in.html").write_text("Delhi")
    (dist / "au.html").write_text("Sydney")
    request = start_preview(dist, database)
    for path, expected in [
        ("/in", "Delhi"),
        ("/in?area=Rajinder+Nagar&max=1100&time=01%3A00", "Delhi"),
        ("/in?id=in-04", "Delhi"),
        ("/in/?max=900&id=au-01", "Delhi"),
        ("/au?area=Harris+Park&max=0&date=2027-02-07", "Sydney"),
        ("/au?id=au-06", "Sydney"),
        ("/au?area=private&market=in", "Sydney"),
        ("/au/", "Sydney"),
        ("/?market=in", "preview"),
    ]:
        response = request("GET", path)
        assert response.status_code == 200
        assert response.text == expected
    for path in ("/in.html", "/au.html"):
        assert request("GET", path).status_code == 404


@pytest.mark.parametrize("regional_pages", [False, True])
def test_unknown_market_paths_return_generic_404(dist, database, regional_pages):
    if regional_pages:
        (dist / "in.html").write_text("Delhi")
        (dist / "au.html").write_text("Sydney")
    request = start_preview(dist, database)
    # The shared request helper also checks privacy headers on every response.
    for path in ("/au/in", "/in/au.html", "/in//", "/au//", "/in/example", "/au/a/b"):
        response = request("GET", path + "?id=private-marker&market=in")
        assert response.status_code == 404
        assert response.headers["content-type"].startswith("text/html")
        assert response.text == "preview"


def test_missing_market_page_uses_generic_shell(dist, database):
    (dist / "au.html").write_text("Sydney")
    request = start_preview(dist, database)
    assert request("GET", "/au").text == "Sydney"
    response = request("GET", "/in/?id=in-01")
    assert response.status_code == 200
    assert response.text == "preview"


def test_private_receipt_and_trusted_confirmation(local_request, database):
    assert local_request("GET", "/api/available").json() == {"ids": ["au-01"]}
    first = local_request("POST", headers=HEADERS, json=REPORT)
    assert first.status_code == 200
    receipt = first.json()["reference"]
    assert UUID(receipt).version == 4
    assert first.json() == {"reference": receipt}
    assert local_request("POST", headers=HEADERS, json=REPORT).json() == first.json()
    assert local_request("GET", "/api/available").json() == {"ids": ["au-01"]}
    assert local_request("GET", f"/api/reports/{receipt}").status_code == 404
    CorrectionStore(database, LISTINGS).confirm_dispute(receipt)
    assert local_request("GET", "/api/available").json() == {"ids": []}
    assert local_request("POST", headers=HEADERS, json=REPORT).status_code == 404


def test_operator_history_stays_private(local_request, database):
    receipt = local_request("POST", headers=HEADERS, json=REPORT).json()["reference"]
    store = CorrectionStore(database, LISTINGS)
    operator = "reviewer-3"
    store.assign(receipt, operator, now=NOW)
    assert local_request("GET", "/api/available").json() == {"ids": ["au-01"]}
    assert local_request("POST", headers=HEADERS, json=REPORT).json() == {"reference": receipt}
    extra = dict(REPORT, operator=operator)
    denied = local_request("POST", headers=HEADERS, json=extra)
    assert denied.status_code == 422
    assert denied.json() == {"detail": "Invalid report"}
    assert local_request("GET", f"/api/reports/{receipt}/history").status_code == 404
    assert store.history(receipt) == [("assigned", operator, NOW.isoformat())]
    store.resolve(receipt, operator, now=NOW + timedelta(minutes=1))
    assert local_request("GET", "/api/available", now=NOW + timedelta(minutes=2)).json() == {
        "ids": []
    }


def test_expiry(local_request):
    cutoff = NOW + timedelta(hours=1)
    assert local_request("GET", "/api/available", now=cutoff).json() == {"ids": []}
    assert local_request("POST", headers=HEADERS, json=REPORT, now=cutoff).status_code == 404


def test_storage_error_fails_closed(local_request, database):
    database.unlink()
    for response in [
        local_request("GET", "/api/available"),
        local_request("POST", headers=HEADERS, json=REPORT),
    ]:
        assert response.status_code == 503
        assert response.json() == {"detail": "Catalogue unavailable"}
    assert not database.exists()


def test_reject_public_database(dist):
    with pytest.raises(ValueError, match="web directory"):
        create_app(dist, dist / "assets" / "queue")


@pytest.mark.parametrize("headers", [{}, {"origin": "null"}, {"origin": ORIGIN + ".example"}])
def test_same_origin_only(local_request, headers):
    assert local_request("POST", headers=headers, json=REPORT).status_code == 403


def test_local_only(local_request):
    assert local_request("GET", "/", client="192.0.2.1").status_code == 403
    assert local_request("GET", "/", headers={"host": "example.org"}).status_code == 403
    assert local_request("POST", headers=HEADERS, data=REPORT).status_code == 415


def test_invalid_data_not_echoed_or_stored(local_request, database):
    for body in [
        dict(REPORT, notes="private"),
        dict(REPORT, category="private"),
        dict(REPORT, listing_id=["private"]),
        "private",
    ]:
        result = local_request("POST", headers=HEADERS, json=body)
        assert result.status_code == 422
        assert result.json() == {"detail": "Invalid report"}
    with closing(sqlite3.connect(database)) as db:
        assert db.execute("SELECT count(*) FROM corrections").fetchone() == (0,)


def test_launcher_disables_access_logging(monkeypatch):
    app = Mock()
    run = Mock()
    monkeypatch.setattr(preview, "create_app", lambda build, database: app)
    monkeypatch.setattr(preview.uvicorn, "run", run)
    preview.main([])
    run.assert_called_once()
    assert run.call_args.args == (app,)
    assert run.call_args.kwargs["host"] == "127.0.0.1"
    assert run.call_args.kwargs["proxy_headers"] is False
    assert run.call_args.kwargs["access_log"] is False


@pytest.fixture
def launcher(tmp_path, monkeypatch, dist):
    monkeypatch.setattr(preview.Path, "home", lambda: tmp_path)
    monkeypatch.setattr(preview, "create_app", lambda build, database: create_app(dist, database))
    run = Mock()
    monkeypatch.setattr(preview.uvicorn, "run", run)
    return tmp_path / ".citytau" / "reports.sqlite", run


def test_explicit_init_only_once(launcher):
    path, run = launcher
    with pytest.raises(SystemExit, match="restore.*--init-db"):
        preview.main([])
    with pytest.raises(SystemExit):
        preview.main(["--init"])
    assert not path.parent.exists()
    preview.main(["--init-db"])
    store = CorrectionStore(path, LISTINGS)
    receipt = store.report("au-01", "price", now=NOW)
    store.confirm_dispute(receipt)
    with pytest.raises(SystemExit, match="already exists"):
        preview.main(["--init-db"])
    run.assert_not_called()
    preview.main([])
    run.assert_called_once()
    assert CorrectionStore(path, LISTINGS).visible_ids(now=NOW) == []


@pytest.mark.parametrize("replacement", [None, b"", b"private data"])
def test_restart_requires_original_queue(launcher, replacement):
    path, run = launcher
    preview.main(["--init-db"])
    path.unlink()
    if replacement is not None:
        path.write_bytes(replacement)
    with pytest.raises(SystemExit, match="restore") as failure:
        preview.main([])
    assert "private data" not in str(failure.value)
    run.assert_not_called()
    if replacement is None:
        assert not path.exists()
    else:
        assert path.read_bytes() == replacement


def test_report_keeps_only_required_fields(local_request, database):
    response = local_request("POST", headers=HEADERS, json=REPORT)
    assert response.status_code == 200
    receipt = response.json()["reference"]
    with closing(sqlite3.connect(database)) as db:
        db.row_factory = sqlite3.Row
        rows = db.execute("SELECT * FROM corrections").fetchall()
        assert [dict(row) for row in rows] == [
            {
                "report_id": receipt,
                "listing_id": REPORT["listing_id"],
                "category": REPORT["category"],
                "reported_utc": NOW.isoformat(),
                "confirmed": 0,
            }
        ]


def test_storage_diagnostic_not_returned(local_request, monkeypatch):
    error = sqlite3.OperationalError("private storage diagnostic")
    monkeypatch.setattr(CorrectionStore, "report", Mock(side_effect=error))
    response = local_request("POST", headers=HEADERS, json=REPORT)
    assert response.status_code == 503
    assert response.json() == {"detail": "Catalogue unavailable"}


@pytest.mark.parametrize("disabled,active", [("au", "in"), ("in", "au")])
def test_market_pause_and_restore(dist, database, monkeypatch, disabled, active):
    paused_id = disabled + "-01"
    live_id = active + "-01"
    listings = {key: LISTINGS["au-01"] for key in (paused_id, live_id)}
    (dist / "listings.json").write_text(json.dumps(listings))
    monkeypatch.setenv("CITYTAU_DISABLED_MARKET", disabled)
    paused = start_preview(dist, database)
    assert paused("GET", "/api/available").json() == {"ids": [live_id]}
    assert paused("GET", f"/{disabled}?id={paused_id}").text == "preview"
    data = dict(REPORT, listing_id=paused_id)
    assert paused("POST", headers=HEADERS, json=data).status_code == 404
    live = dict(REPORT, listing_id=live_id)
    receipt = paused("POST", headers=HEADERS, json=live).json()["reference"]
    with closing(sqlite3.connect(database)) as db:
        assert db.execute("SELECT listing_id FROM corrections").fetchall() == [(live_id,)]

    monkeypatch.delenv("CITYTAU_DISABLED_MARKET")
    assert paused("GET", "/api/available").json() == {"ids": [live_id]}
    restored = start_preview(dist, database)
    assert restored("GET", "/api/available").json() == {"ids": list(listings)}
    assert restored("POST", headers=HEADERS, json=live).json() == {"reference": receipt}
    assert restored("POST", headers=HEADERS, json=data).status_code == 200


@pytest.mark.parametrize("invalid", ["", "AU", "in,au", "au ", "other"])
def test_reject_invalid_market(dist, uninitialized, monkeypatch, invalid):
    monkeypatch.setenv("CITYTAU_DISABLED_MARKET", invalid)
    with pytest.raises(ValueError, match="CITYTAU_DISABLED_MARKET"):
        create_app(dist, uninitialized)
    assert not uninitialized.exists()


def test_require_market_prefix(dist, uninitialized):
    (dist / "listings.json").write_text(json.dumps({"other": LISTINGS["au-01"]}))
    with pytest.raises(ValueError, match="listing IDs"):
        create_app(dist, uninitialized)
    assert not uninitialized.exists()


LIBRARY = dict(
    id="in-01",
    market="in",
    name="Demo \u00b7 library",
    area="Rajinder Nagar",
    summary="Demo",
    features=["Desk", "Lights"],
    priceMinor=None,
    currency="INR",
    unit="month",
    open="09:00",
    close="18:00",
)
EVENT = dict(
    id="au-01",
    market="au",
    name="Demo \u00b7 event",
    area="Parramatta",
    summary="Demo",
    features=["Family", "Outdoors"],
    priceMinor=0,
    currency="AUD",
    unit="person",
    starts="2027-01-02T11:00:00+11:00",
    ends="2027-01-02T12:00:00+11:00",
)


@pytest.fixture
def catalogue(dist):
    expiry = (NOW + timedelta(days=1)).isoformat()
    metadata = {
        "in-01": {"expires": expiry},
        "au-01": {"expires": expiry, "ends": EVENT["ends"]},
        "in-02": {"expires": expiry},
    }
    (dist / "listings.json").write_text(json.dumps(metadata))
    items = [dict(LIBRARY, id="in-02", priceMinor=120000), EVENT, LIBRARY]
    (dist / "fixtures.json").write_text(json.dumps(items))
    return items, metadata


def test_catalogue_filters_before_delivery(dist, database, catalogue):
    items, metadata = catalogue
    request = start_preview(dist, database)
    assert request("GET", "/fixtures.json").status_code == 404
    assert request("GET", "/api/catalogue/other").status_code == 404
    assert request("GET", "/api/catalogue/in?market=au").json() == {"items": [items[0], LIBRARY]}
    assert request("GET", "/api/catalogue/au").json() == {"items": [EVENT]}
    cutoff = NOW + timedelta(hours=1)
    assert request("GET", "/api/catalogue/au", now=cutoff).json() == {"items": []}
    assert request("GET", "/api/catalogue/in", now=NOW + timedelta(days=1)).json() == {"items": []}

    receipt = request("POST", headers=HEADERS, json=REPORT).json()["reference"]
    assert request("GET", "/api/catalogue/au").json() == {"items": [EVENT]}
    CorrectionStore(database, metadata).confirm_dispute(receipt)
    assert request("GET", "/api/catalogue/au").json() == {"items": []}
    assert request("GET", "/api/catalogue/in").json() == {"items": [items[0], LIBRARY]}


@pytest.mark.parametrize("access", [None, "full", {"slot": "8 hours per day"}])
def test_monthly_access_preserves_legacy_rows_and_null_prices(dist, database, catalogue, access):
    items, _ = catalogue
    items[2] = LIBRARY | {"monthlyAccess": access}
    (dist / "fixtures.json").write_text(json.dumps(items))
    request = start_preview(dist, database)
    assert request("GET", "/api/catalogue/in").json() == {"items": [items[0], items[2]]}
    assert request("GET", "/api/catalogue/au").json() == {"items": [EVENT]}


@pytest.mark.parametrize(
    "access",
    [
        "unknown",
        True,
        {},
        {"slot": None},
        {"slot": 8},
        {"slot": " \t\ufeff"},
        {"slot": "Morning", "extra": True},
        {"slot": "HTTPS://example.org"},
        {"slot": "www.example.org"},
        {"slot": "sample@example.org"},
        {"slot": "1234567"},
    ],
)
def test_invalid_monthly_access_rejects_whole_catalogue(dist, database, catalogue, access):
    items, _ = catalogue
    items[0]["monthlyAccess"] = access
    (dist / "fixtures.json").write_text(json.dumps(items))
    request = start_preview(dist, database)
    for market in ("in", "au"):
        assert request("GET", "/api/catalogue/" + market).status_code == 503


def test_access_does_not_make_price_optional(dist, database, catalogue):
    items, _ = catalogue
    items[2] = LIBRARY | {"monthlyAccess": "full"}
    del items[2]["priceMinor"]
    (dist / "fixtures.json").write_text(json.dumps(items))
    assert start_preview(dist, database)("GET", "/api/catalogue/in").status_code == 503


def test_refresh_tracks_only_returned_rows(dist, database, catalogue):
    items, metadata = catalogue
    expiry = NOW + timedelta(hours=2, microseconds=1999)
    metadata["in-01"]["expires"] = expiry.isoformat()
    (dist / "listings.json").write_text(json.dumps(metadata))
    request = start_preview(dist, database)
    path = "/api/catalogue/in"
    result = request("GET", path)
    assert result.json() == {"items": [items[0], LIBRARY]}
    assert result.headers[REFRESH] == "7200001"
    assert request("GET", "/api/catalogue/au").headers[REFRESH] == "3600000"
    assert REFRESH not in request("GET", "/api/available").headers
    assert REFRESH not in request("GET", "/api/catalogue/unknown").headers

    store = CorrectionStore(database, metadata)
    receipt = store.report("in-01", "price", now=NOW)
    assert request("GET", path).headers[REFRESH] == "7200001"
    store.confirm_dispute(receipt)
    result = request("GET", path)
    assert result.json() == {"items": [items[0]]}
    assert result.headers[REFRESH] == "86400000"


def test_refresh_at_event_end(dist, database, catalogue):
    path = "/api/catalogue/au"
    end = datetime.fromisoformat(EVENT["ends"])
    clock = Mock(side_effect=[end - timedelta(microseconds=999), end])
    request = start_preview(dist, database, clock=clock)
    last = request("GET", path)
    clock.assert_called_once_with()
    assert last.headers[REFRESH] == "0"
    assert last.json() == {"items": [EVENT]}
    empty = request("GET", path)
    assert REFRESH not in empty.headers
    assert empty.json() == {"items": []}


@pytest.mark.parametrize("paused", ["in", "au"])
def test_catalogue_market_pause(dist, database, catalogue, paused, monkeypatch):
    monkeypatch.setenv("CITYTAU_DISABLED_MARKET", paused)
    request = start_preview(dist, database)
    empty = request("GET", "/api/catalogue/" + paused)
    assert empty.json() == {"items": []}
    assert REFRESH not in empty.headers
    active = "au" if paused == "in" else "in"
    expected = [item for item in catalogue[0] if item["market"] == active]
    assert request("GET", "/api/catalogue/" + active).json() == {"items": expected}


@pytest.mark.parametrize(
    "change",
    [
        {"extra": "private"},
        {"monthlyAccess": None},
        {"monthlyAccess": "full"},
        {"monthlyAccess": {"slot": "Morning"}},
        {"market": "in"},
        {"id": "in-02"},
        {"id": "au-09"},
        {"features": ["Family", 12]},
        {"features": "Family"},
        {"features": ["Family"]},
        {"features": ["Family", "Family"]},
        {"features": ["Family", "Outdoors", "Other"]},
        {"features": ["Family", "a" * 21]},
        {"features": ["Family", "\U0001f600" * 11]},
        {"features": ["Family", "www.example.org"]},
        {"summary": "Contact sample@example.org"},
        {"summary": "HTTPS://example.org"},
        {"summary": "1234567"},
        {"name": "Example"},
        {"name": "Demo \u00b7  extra space"},
        {"area": "Rajinder Nagar"},
        {"name": " "},
        {"area": None},
        {"summary": {}},
        {"currency": "INR"},
        {"unit": "group"},
        {"priceMinor": True},
        {"priceMinor": 2**53},
        {"priceMinor": -1},
        {"ends": "2027-01-02T13:00:00+11:00"},
        {"starts": "2027-01-02T09:00:00+10:00"},
        {"starts": "2027-01-02T11:00:00.123456+11:00"},
        {"starts": EVENT["ends"]},
    ],
)
def test_bad_catalogue_fails_closed(dist, database, catalogue, change):
    items, _ = catalogue
    items[1] = EVENT | change
    (dist / "fixtures.json").write_text(json.dumps(items))
    request = start_preview(dist, database)
    for market in ("in", "au"):
        response = request("GET", "/api/catalogue/" + market)
        assert response.status_code == 503
        assert REFRESH not in response.headers
        assert response.json() == {"detail": "Catalogue unavailable"}


@pytest.mark.parametrize("content", [None, "private", "{}", "[]"])
def test_missing_or_incomplete_catalogue(dist, database, content):
    if content is not None:
        (dist / "fixtures.json").write_text(content)
    request = start_preview(dist, database)
    response = request("GET", "/api/catalogue/au")
    assert response.status_code == 503
    assert response.json() == {"detail": "Catalogue unavailable"}
    assert request("GET", "/api/available").json() == {"ids": ["au-01"]}


def test_catalogue_rejects_bad_id_even_when_index_matches(dist, database, catalogue):
    items, metadata = catalogue
    items[0]["id"] = "in-123"
    metadata["in-123"] = metadata.pop("in-02")
    (dist / "listings.json").write_text(json.dumps(metadata))
    (dist / "fixtures.json").write_text(json.dumps(items))
    assert start_preview(dist, database)("GET", "/api/catalogue/in").status_code == 503


def test_reject_invalid_event_metadata_before_opening_store(dist, uninitialized, catalogue):
    _, metadata = catalogue
    metadata["au-01"] = None
    (dist / "listings.json").write_text(json.dumps(metadata))
    with pytest.raises(ValueError, match="Invalid listing metadata"):
        start_preview(dist, uninitialized)
    assert not uninitialized.exists()
