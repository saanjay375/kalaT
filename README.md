# CityTau

## Guest discovery

From `frontend` with Node 22.12+ run `npm ci`, `npm test`, `npm run build`, then `npm run preview`. Open the printed loopback URL at `/in` or `/au`. For browser regression tests run `node verify.mjs` after building with Playwright Chromium installed, or set `BROWSER_CHANNEL=msedge` for installed Edge. Production-style previews require an index fallback for both paths. There is no API, account or live availability in this fictional dataset.

Links retain the applied area, budget, local time or calendar date and selected example. A zero budget finds only free options. Unknown fees are excluded with any maximum. Delhi closing times are exclusive. Sydney dates refer to the event start in local time. The example weekend is fixed for reproducible tests.

City photography from Unsplash under the [Unsplash Licence](https://unsplash.com/license) · [Delhi](https://unsplash.com/photos/people-walking-on-brown-concrete-arch-during-daytime-_q0DyZcOlMY) · [Sydney](https://unsplash.com/photos/sydney-opera-house-near-body-of-water-during-daytime-JmuyB_LibRo).

## Offline screening

The proposed GitHub Actions workflow in `ci/catalog.yml` is inactive until a maintainer with workflow access installs it under `.github/workflows/` through a reviewed change. It targets standard GitHub-hosted runners only. The checks cover tracked files with detect-secrets, the dependency lock, installation, licence inventory, lint, formatting and tests. Run `uv pip check` and `uv run --locked python check_licenses.py` after syncing in `backend`. Review new dependencies and their terms before updating the inventory.

Distinct branches with identical names in one locality are held for review.

Private files live outside the checkout. Keep the field-level permission review and cancellation lookup URL there, under the opaque reference `evidence:<slug>`. Screen only the minimal facts in a dictionary. A reference has a syntax check, not a lookup. Never treat it as proof by itself.

Collision checks use stable IDs or normalised names and localities. Events also use venue and start instant. A malformed cancellation with a recognisable series blocks its whole series pending review. Changed names or missing identity fields require separate manual resolution. Review different plans at a single library together.

Offline catalogue checks for Delhi study libraries and Sydney events. Requires Python 3.12 or 3.13 and uv.

From `backend` run `uv sync --locked`, then `uv run pytest`, `uv run ruff check` and `uv run ruff format --check`.

Pass a complete batch of dictionaries to `catalog.screen` with an offset-aware clock and a positive maximum age. See the fictional records in `backend/tests/test_catalog.py`. The result contains candidate models and quarantine row numbers with reasons. Recheck before display. Review duplicates together. Times use explicit offsets, with event times in Sydney local time. Unknown prices use null. Zero means free. Amounts are integer minor currency units.

Keep source material, evidence, identifiers for real people, reports and operational records outside this repository in private storage. Use synthetic fixtures only. A rights reference must identify a private review covering each field, its provenance and permitted uses. Screening cannot establish permission, confirm a business contact or verify a venue. No record is approved for public use by this library. Do not expose the internal models directly through a public API.
