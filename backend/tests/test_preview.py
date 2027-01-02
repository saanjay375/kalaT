import asyncio
import json
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import pytest

from corrections import CorrectionStore
from preview import create_app

NOW = datetime(2027, 1, 2, tzinfo=UTC)
LISTINGS = {"au-01": {"expires": (NOW + timedelta(hours=1)).isoformat()}}
ORIGIN = "http://127.0.0.1:8000"
HEADERS = {"origin": ORIGIN}
REPORT = {"listing_id": "au-01", "category": "price"}


@pytest.fixture
def dist(tmp_path):
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "assets" / "test.js").write_text("test")
    (root / "index.html").write_text("preview")
    (root / "listings.json").write_text(json.dumps(LISTINGS))
    return root


@pytest.fixture
def database(tmp_path):
    return tmp_path / "private" / "reports.sqlite"


@pytest.fixture
def local_request(dist, database):
    instant = NOW
    app = create_app(dist, database, lambda: instant)

    async def fetch(method, path, client="127.0.0.1", **kwargs):
        transport = httpx.ASGITransport(app=app, client=(client, 1234))
        async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as session:
            response = await session.request(method, path, **kwargs)
            assert response.headers["cache-control"] == "no-store"
            return response

    def request(method, path="/api/reports", *, now=NOW, **kwargs):
        nonlocal instant
        instant = now
        return asyncio.run(fetch(method, path, **kwargs))

    return request


def test_preview_routes(local_request):
    for path in ["/", "/au", "/in", "/au/", "/in/example?id=in-02"]:
        assert local_request("GET", path).text == "preview"
    assert local_request("GET", "/assets/test.js").text == "test"
    for path in ["/docs", "/openapi.json", "/listings.json", "/reports.sqlite", "/api/confirm"]:
        assert local_request("GET", path).status_code == 404
    assert local_request("GET").status_code == 405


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


def test_invalid_data_not_echoed(local_request):
    for body in [
        dict(REPORT, notes="private"),
        dict(REPORT, category="private"),
        dict(REPORT, listing_id=["private"]),
        "private",
    ]:
        result = local_request("POST", headers=HEADERS, json=body)
        assert result.status_code == 422
        assert "private" not in result.text
