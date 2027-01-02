import io
import json
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

import operator_queue as cli
from corrections import CorrectionStore


@pytest.fixture
def environment(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("CITYTAU_DISABLED_MARKET", raising=False)
    manifest = tmp_path / "dist" / "listings.json"
    manifest.parent.mkdir()
    monkeypatch.setattr(cli, "MANIFEST", manifest)
    now = datetime.now(UTC)
    listings = {"in-01": {"expires": (now + timedelta(days=1)).isoformat()}}
    manifest.write_text(json.dumps(listings))
    return tmp_path / ".citytau" / "reports.sqlite", listings, now


def test_queue_and_history(environment, monkeypatch, capsys):
    db, listings, now = environment
    CorrectionStore.initialize(db)
    store = CorrectionStore(db, listings)
    assert cli.main(["queue"]) == 0
    assert "Open issues: 0  Affected listings: 0" in capsys.readouterr().out
    price = store.report("in-01", "price", now=now)
    contact = store.report("in-01", "contact", now=now)
    store.assign(contact, "reviewer-2", now=now)
    assert cli.main(["queue"]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert lines[0] == "Open issues: 2  Affected listings: 1"
    assert contact in lines[1] and "reviewer-2" in lines[1] and price in lines[2]
    assert f"assigned={now.isoformat()}" in lines[1]

    store.resolve(contact, "reviewer-2", now=now)
    monkeypatch.setenv("CITYTAU_DISABLED_MARKET", "in")
    assert cli.main(["queue"]) == 0
    pending = capsys.readouterr().out
    assert price in pending and "paused" in pending and "suppressed" in pending
    assert contact not in pending
    monkeypatch.setattr(sys, "stdin", io.StringIO(contact + "\n"))
    assert cli.main(["show"]) == 0
    history = capsys.readouterr().out
    assert "assigned  reviewer-2" in history and "confirmed  reviewer-2" in history

    store.confirm_dispute(price)
    monkeypatch.setattr(sys, "stdin", io.StringIO(price + "\n"))
    assert cli.main(["show"]) == 0
    assert "operator history unavailable" in capsys.readouterr().out


@pytest.mark.parametrize("failure", ["missing", "corrupt", "receipt", "manifest", "args", "eof"])
def test_generic_failure(environment, monkeypatch, capsys, failure):
    db, _, _ = environment
    args = ["queue"]
    if failure != "missing":
        db.parent.mkdir()
        if failure == "corrupt":
            db.write_bytes(b"private")
        else:
            CorrectionStore.initialize(db)
    if failure == "manifest":
        cli.MANIFEST.write_text("private")
    if failure in ("receipt", "eof"):
        args = ["show"]
        monkeypatch.setattr(sys, "stdin", io.StringIO("a" * 32 if failure == "receipt" else ""))
    if failure == "args":
        args = ["show", "private"]
    assert cli.main(args) != 0
    result = capsys.readouterr()
    assert result.out == ""
    assert result.err.strip() in (cli.USAGE, "Unable to read the private queue or receipt.")
    if failure == "missing":
        assert not db.parent.exists()
