from types import SimpleNamespace

from check_licenses import check


def test_unreviewed_even_on_another_platform():
    assert check([{"name": "extra", "version": "1"}], [])


def test_metadata_change_or_missing_declaration():
    packages = [{"name": "pydantic-core", "version": "1"}]
    for licence in ("", "unexpected", "MIT"):
        dist = SimpleNamespace(
            name="Pydantic_Core", version="1", metadata={"License-Expression": licence}
        )
        assert bool(check(packages, [dist])) == (licence != "MIT")


def test_missing_and_mismatched_version():
    packages = [{"name": "pydantic", "version": "2"}]
    dist = SimpleNamespace(name="pydantic", version="1", metadata={"License": "MIT"})
    assert check(packages, [])
    assert check(packages, [dist])


def test_multi_version_lock_requires_review():
    packages = [{"name": "pydantic", "version": v} for v in ("1", "2")]
    dist = SimpleNamespace(name="pydantic", version="2", metadata={"License": "MIT"})
    assert check(packages, [dist])


def test_platform_specific_package(monkeypatch):
    packages = [{"name": "colorama", "version": "0.4.6"}]
    monkeypatch.setattr("sys.platform", "linux")
    assert not check(packages, [])
    monkeypatch.setattr("sys.platform", "win32")
    assert check(packages, [])
