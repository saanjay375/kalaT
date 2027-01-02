"""Flag unreviewed dependencies and metadata changes in the synced environment."""

import re
import sys
import tomllib
from importlib.metadata import distributions
from pathlib import Path

REVIEWED = {
    "annotated-doc": "MIT",
    "anyio": "MIT",
    "certifi": "MPL-2.0",
    "click": "BSD-3-Clause",
    "fastapi": "MIT",
    "h11": "MIT",
    "httpcore": "BSD-3-Clause",
    "httpx": "BSD-3-Clause",
    "idna": "BSD-3-Clause",
    "opentelemetry-api": "Apache-2.0",
    "starlette": "BSD-3-Clause",
    "uvicorn": "BSD-3-Clause",
    "annotated-types": "MIT",
    "colorama": "BSD License",
    "iniconfig": "MIT",
    "packaging": "Apache-2.0 OR BSD-2-Clause",
    "pluggy": "MIT",
    "pydantic": "MIT",
    "pydantic-core": "MIT",
    "pygments": "BSD-2-Clause",
    "pytest": "MIT",
    "ruff": "MIT",
    "typing-extensions": "PSF-2.0",
    "typing-inspection": "MIT",
    "tzdata": "Apache-2.0",
}


def check(packages, installed):
    locked = {}
    for package in packages:
        name = package["name"]
        if name == "citytau-catalog":
            continue
        if name in locked:
            return [f"Review multiple lock entries: {name}"]
        locked[name] = package["version"]
    errors = [f"Unreviewed dependency: {name}" for name in sorted(locked - REVIEWED.keys())]
    expected = set(locked)
    if sys.platform != "win32":
        expected.discard("colorama")  # pytest conditional dependency
    for dist in installed:
        name = re.sub(r"[-_.]+", "-", dist.name.lower())
        if name not in expected or dist.version != locked.get(name):
            errors.append(f"Unexpected distribution or version: {name}")
        expected.discard(name)
        meta = dist.metadata
        declared = meta.get("License-Expression") or meta.get("License")
        if not declared and name == "colorama":
            if "License :: OSI Approved :: BSD License" in meta.get_all("Classifier", []):
                declared = "BSD License"
        if name not in locked or not declared or declared != REVIEWED.get(name):
            errors.append(f"Review licence metadata: {name}")
    errors.extend(f"Missing distribution: {name}" for name in sorted(expected))
    return errors


if __name__ == "__main__":
    lock = tomllib.loads(Path(__file__).with_name("uv.lock").read_text(encoding="utf8"))
    issues = check(lock["package"], distributions())
    if issues:
        raise SystemExit("\n".join(issues))
