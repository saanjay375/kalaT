# CityTau

## Guest discovery

This local preview uses fictional data. Its HTTP responses include `X-Robots-Tag: noindex, nofollow`. Preview pages also carry a robots meta tag and omit canonical links. There is no public sitemap. These indexing instructions provide no access control.

The preview serves `/`, `/in` and `/au` with HTTP 200. The market routes also accept a trailing slash. Unknown paths beneath a market return HTTP 404 with the generic preview page. With JavaScript enabled, visitors see an unavailable-page notice and can continue browsing that market. Invalid filters on a valid route still return HTTP 200.

The browser recognises percent-encoded market names in incoming URLs. For example, `/%61u?id=au-01` opens the same Sydney event as `/au?id=au-01`. Copied links use the plain market name.

Install uv, Python 3.12 or 3.13 and Node 22.12+. From `frontend` run `npm ci`, `npm test` and `npm run build`.

1. For a new installation with no previous reports, run `npm run preview -- --init-db` once. This creates the private correction queue and exits. It refuses to overwrite an existing file.
2. Start or restart the preview with `npm run preview`. Visit http://127.0.0.1:8000/in or http://127.0.0.1:8000/au. Restart after rebuilding. The site and local API use fictional examples only.

If a previously used queue is missing, empty or incompatible, keep the preview stopped. Check the account, path and file access, then restore the original database from a verified backup if needed. Never use `--init-db` for recovery. A new queue would lose prior reports and could make withdrawn listings visible. Verify receipts and withdrawals before resuming use.

Before upgrading, back up the queue with the preview stopped. Startup recognises the two shipped schemas. For the original corrections-only schema, it adds the handoff table and preserves existing receipts and confirmations. It cannot reconstruct old handoff events or identify a different database with the same schema.

New and upgraded queues carry a schema version. A missing handoff table then stops startup. Older unmarked files with a missing handoff table can look identical to the original corrections-only format. If you expect reviewer assignments, verify the handoff table against your backup before upgrading.

After building, run `uv run --locked python verify_ui.py` from `backend` with Playwright Chromium installed, or set `BROWSER_CHANNEL=msedge` for installed Edge. The browser tests use a disposable database and a fixed January 2027 clock. The interactive preview uses the current time. Delhi examples expire on 1 March 2027 at midnight Delhi time and Sydney events at their respective end times. Maps links specify only the neighbourhood. No example has a verified public business number.

The browser requests visible fictional listings from `GET /api/catalogue/in` or `GET /api/catalogue/au`. The server checks expiry, market pause and confirmed disputes on each request. The older `GET /api/available` still returns visible IDs only. Guests can submit an example ID and an issue category to `POST /api/reports`. Reports are stored in `~/.citytau/reports.sqlite` outside the checkout. Keep this directory private. Repeated reports of the same issue share a receipt. Pending reports do not remove a listing. After submission, focus moves from the report button to the receipt unless the visitor has already moved elsewhere. A failed request keeps the button available for keyboard retry. Only a trusted local operator can confirm a dispute through the assigned or legacy workflow. The listing disappears on the next availability check. Never reuse IDs. The browser bundle excludes fixture records. The build directory contains the complete fictional catalogue in `fixtures.json` and timing information in `listings.json`. Serve it only through the loopback preview, which keeps these files off public routes. Never serve the whole build directory as static files. Previously received data cannot be recalled. Keep real records and private information out of this demo.

Links retain the applied area, budget, local time or calendar date. Only links copied from a current detail page include the selected example. If the requested example is unavailable or outside the filters, **Copy results link** shares the results instead.

Opening a copied link checks the current catalogue again. If the example has disappeared, the page keeps the applied filters and explains that the example is unavailable. If the catalogue cannot load, use **Retry** to check the original link again.

When the entire market is empty, **Check again** requests fresh listings once. Applied filters stay in the link and unfinished edits return with the form. An empty market does not poll in the background.

If the listing becomes unavailable when you submit a correction, the preview tells you that attempt failed and checks the catalogue again. An earlier attempt may have succeeded. **Retry** reloads listings without resubmitting the report.

If the connection drops before a receipt arrives, the report may already be saved. Submit again with the same listing and reason while the listing is available. The server returns the existing receipt if it saved the first request. The browser does not retry automatically.

Changing the reason after an unconfirmed submission keeps a warning visible and identifies the original reason to retry. Submitting a different reason reports a separate issue. Changing the selection alone sends nothing. The browser rejects redirects on report submissions.

A zero budget finds only free options. Unknown fees are excluded with any maximum. Delhi closing times are exclusive. Sydney dates refer to the event start in local time. The example weekend is fixed for reproducible tests.

City photography from Unsplash under the [Unsplash Licence](https://unsplash.com/license) · [Delhi](https://unsplash.com/photos/people-walking-on-brown-concrete-arch-during-daytime-_q0DyZcOlMY) · [Sydney](https://unsplash.com/photos/sydney-opera-house-near-body-of-water-during-daytime-JmuyB_LibRo).

## Preview privacy

Anyone with a copied link can see its filters and any included example ID. The browser may keep them in history or on the clipboard. The link excludes correction categories, receipts and unrelated query parameters. Opening directions sends the neighbourhood and region to Google Maps. The preview suppresses the referring URL.

When clipboard access fails, the read-only fallback contains the same link as a successful copy. Both use applied filters and exclude unsaved edits. Browser checks simulate denial and retry in both markets with a visible correction receipt and with restored filter edits. They use a simulated clipboard.

Assigned cases also have a private history of role aliases, event types and decision times. The local report stores the listing ID, category, first submission time in UTC, receipt ID and confirmation flag. It collects no reporter name or free text. A receipt alone gives guests no access to read or moderate reports. The documented launcher disables HTTP access logging. The preview asks clients not to cache responses. Neither control removes browser history, screenshots or copies held in backups.

There is no automatic deletion. Listing expiry, market pauses and confirmed disputes do not erase the report. Restrict access to the local account and its backups. Before using real data, define retention, deletion and moderation responsibilities and keep confirmed suppression independent of report cleanup. No public submissions are enabled.

## Local correction handoff

Use the trusted local Python process and a private database outside the checkout. The preview exposes no operator endpoint. For synthetic rehearsals, use a role alias such as `reviewer-3` and offset-aware timestamps. The alias is a label, not authentication. Restrict database access to trusted operators.

1. Call `store.assign(reference, "reviewer-3", now=assigned_at)`. Assignment leaves the listing visible and records the role and time.
2. After verifying the issue, call `store.resolve(reference, "reviewer-3", now=confirmed_at)` with the same role. This operation confirms a dispute. It records the decision and hides the listing together. It does not dismiss or reinstate a listing.
3. Inspect `store.history(reference)` locally for the ordered event types, role aliases and UTC times. Same-role retries of the current action preserve the first timestamp. No reassignment or backwards timestamps are allowed.

The older `confirm_dispute` operation remains available for unassigned reports. It cannot bypass an open assignment. Historical confirmations without recorded events retain an empty history. Keep a backup of the private database before using the new schema. Do not run earlier writers against a queue with open assignments. No deadlines or automatic cleanup are configured.

### Inspect the local queue

From `backend`, with the preview built and its current database already initialized, run `uv run --locked python operator_queue.py queue`. To inspect one case, run `uv run --locked python operator_queue.py show` and enter the exact receipt at the prompt. Treat the output as private. Neither command creates a database or changes a report. Use the same build and `CITYTAU_DISABLED_MARKET` setting as the running preview.

The queue counts open receipts and distinct affected listings separately. It includes assigned reports. Unflagged reports appear first. Within each group, unavailable, contact and location reports take priority, followed by other categories. Ties use the oldest first submission and then the receipt. A priority label cannot establish a safety issue or confirm a dispute.

Flags can overlap. A suppressed listing has a confirmed dispute, but other reports about it remain open. Paused, missing and expired listings also stay in the backlog. A clock flag calls for checking timestamps. Age is elapsed seconds since the first report, with no business-day deadline implied. Use `show` to review a closed case and its available history.

## Expiry on open pages

For nonempty results the catalogue sends the remaining time to the first visible deadline in `X-CityTau-Refresh-Ms`. The browser deducts request time, clears the current results at expiry and checks availability again. Browser suspension can delay timers. Focus checks the deadline. Hiding the tab clears loaded listings and cancels in-flight catalogue reads. Returning fetches a fresh catalogue before showing listings, even before expiry. A pending correction continues without automatic resubmission. Empty catalogues and failed loads stay idle on tab switches. A newly confirmed dispute takes effect at the next availability check.

An automatic refresh keeps the correction form, pending submission and any receipt in memory for the same surviving detail. Leaving the page or losing that detail clears the form state. A stale response is withheld and retried once before showing Retry.

Result cards show the same short description as the detail page. You can compare study spaces or check what to bring to an event before opening it.

An open results page keeps unfinished filter edits in memory across a refresh or retry. Results and copied links use the last applied filters until you select Apply filters. Reset or leaving the page discards the draft.

When a Sydney date has no matches, the preview offers the closest earlier and later start dates with visible events that match the applied suburb and budget. Each link shows the number of events starting on that Sydney calendar date. Selecting a date keeps the other applied filters.

If a price limit leaves no results, the preview offers the lowest known price that satisfies all other applied filters. Choosing the suggested limit keeps those filters. The preview never changes the budget automatically. It skips unknown prices and recalculates the suggestion when the catalogue changes.

Enter a plain budget or paste the amount from a card, such as `₹1,250` in Delhi or `A$12.50` in Sydney. Omit the billing unit. The form checks local currency symbols and comma grouping. Applied and shared links use plain amounts such as `max=1250` or `max=12.50`.

## Regional preview pages

The build supplies a Delhi page at `/in` and a Sydney page at `/au`. Their initial titles and descriptions identify the section even before JavaScript runs. The root and unknown nested routes use the generic preview page. The preview keeps indexing disabled on every page. Rebuild before testing regional metadata, as older builds fall back to the generic page.

## Locality links

The area filter accepts differences in case and spacing within the selected market. Delhi also recognises the catalogue's spelling variants and ORN for Old Rajinder Nagar. Rajinder Nagar stays separate. Shared links use the catalogue name. A recognised area with no available matches keeps its filter. An unknown area clears the locality filter with a warning.

Links can also use a single hyphen between words in an area name, such as `/au?area=harris-park` or `/in?area=old-rajinder-nagar`. An exact catalogue name takes precedence. Copied links retain the standard spelling and other applied filters.

The preview ignores zero-width spaces (U+200B) and variation selectors (U+FE00 through U+FE0F and U+E0100 through U+E01EF) in pasted area names. They can occur inside a word or next to a separator. A multiword name still needs a space or a supported hyphen between words.

When the preview cleans a link, it remembers warnings about an unavailable page, invalid filters or a missing listing across catalogue rechecks in that document. These warnings keep sponsorship hidden. Opening the cleaned results link in a fresh page starts without the old warnings. The preview retains only the warning flags for this purpose.

During an automatic availability check, keyboard focus follows the correction reason, submit button or receipt if the same listing returns. A report confirmed during the check takes focus on its receipt when the submit button previously had focus. Moving away, hiding the tab or a failed catalogue read cancels restoration.

On a loaded guide, press Tab and then Enter to skip the navigation and filters. Focus moves to the results heading or the selected listing without changing the link. The heading refers to any link warnings. A catalogue refresh restores focus there if the visitor has stayed on the heading.

Sydney events are filtered by the date they start in Sydney. An overnight event shows both dates. The UTC offset applies to the whole range unless the clocks change, in which case both offsets appear. Events with nonzero seconds show seconds at both ends.

When a Delhi time filter is applied, results and details show the time from that selection until the venue closes. The calculation includes overnight hours and excludes the closing minute. A 24-hour venue has no closing countdown. Editing the time leaves the current result unchanged until the visitor applies the new filter.

Delhi's **Open at** filter checks the venue's opening hours. Each monthly fee has a separate access note on the card and the detail page. In fictional library payloads, `monthlyAccess` accepts `"full"` or a slot such as `{"slot":"8 hours per day"}`. Missing or null means the included hours are unknown. A matching venue time and price cannot guarantee an available seat or a specific slot. Sydney records omit this field.

## When filters return no matches

If removing one filter would reveal current listings, the empty results page offers that change with the matching count. Each link keeps the other applied filters. Removing the price limit can reveal unknown fees. The visitor chooses whether to change filters. When clearing the only filter would show the whole market, the existing show-all link handles that case.

## Comparing prices

The preview compares Delhi libraries in INR per month and Sydney events in AUD per person. Each fixture must declare its currency and unit, even for free or unknown prices. Use integer paise or cents, zero for free and null for unknown. A budget excludes unknown prices. The build rejects unsupported billing, and the guest filter also excludes it. The catalogue can screen daily, shift and group offers separately. Leave them out of this preview until visitors can select matching budget units.

## Offline analytics checks

The browser suite runs Delhi and Sydney concurrently in separate browser contexts against the same disposable preview. Before consent it follows each market's filters, details and return links. It checks loopback requests, cookies and browser storage for one second per view with service workers blocked. The offline attribution journeys then run concurrently with independent consent decisions. These local checks cannot rule out later activity or establish production capacity.

Separate test code models consent and attribution in memory. Each eligible document may count one view and one event per deliberate directions activation. The observer records only the event name, portal and market. It prevents outbound navigation, discards its buffer on withdrawal and never replays earlier activity. No analytics client, consent interface or event collector is installed in the preview. These checks do not verify live analytics configuration.

Each pre-consent journey also advances the browser clock to trigger an automatic detail refresh. The check shortens one response lifetime, verifies the replacement detail and checks storage again. All five catalogue requests must omit cookies and the referring URL, including the refresh from a link containing a budget and listing ID.

## Preview sponsorship

Delhi asks about UPSC preparation and Sydney asks about school entrance tests. The offline browser checks distinguish sponsor activations on eligible results pages from directions on details. They intercept both before navigation. The test recorder requires consent and stores only the event name, portal and market in memory. The application sends no click reports.

One labelled CogTeo placement appears below the filters on valid result pages with matches. It discloses common ownership. It is separate from listing selection, order and counts. The link uses the market path without visitor filters, referral parameters or a referring URL. Choosing the link leaves the preview. No sponsor resources are fetched to render the placement.

To disable the preview’s copy buttons, notices and manual copy field, set `VITE_SHOW_COPY=0` for both the build and browser verification. This switch is independent of sponsorship. Navigation still uses the applied filters and selected listing ID. Visitors can still copy the address from their browser, including any applied budget.

The disabled build runs the metadata, collection, attribution and keyboard checks plus dedicated navigation checks at 375 and 1280 pixels. Unset the flag, rebuild and restart the preview to restore copying. Run the full guest and link reopening suites with the flag unset.

To compare builds, set `VITE_SHOW_SPONSOR=0` in the shell before both `npm run build` and the browser verification command. Unset it and rebuild to restore the placement. Restart the preview after each build. The local checks verify the link destination and disclosure without validating the external service.

## Rehearse a market pause

Set `CITYTAU_DISABLED_MARKET` to `in` or `au` before starting the local preview. Restart the preview and reload the page. The paused market has no available examples and its correction requests return 404. The other market remains usable. Both routes and all fictional assets remain in the build. Unset the variable and restart to restore access. Any other value fails startup. Keep stable, unique IDs prefixed with the matching market.

Run the full browser suite with the variable unset. It includes keyboard journeys at 320px and 375px with delayed JavaScript and photo delivery. These simulate slow resources and check accessible names, focus and navigation. Screen reader speech and actual connection speeds require separate verification.

## Offline screening

The proposed GitHub Actions workflow in `ci/catalog.yml` is inactive until a maintainer with workflow access installs it under `.github/workflows/` through a reviewed change. It targets standard GitHub-hosted runners only. The checks cover tracked files with detect-secrets, the dependency lock, installation, licence inventory, lint, formatting and tests. Run `uv pip check` and `uv run --locked python check_licenses.py` after syncing in `backend`. Review new dependencies and their terms before updating the inventory.

Distinct branches with identical names in one locality are held for review.

For each refresh, screen the entire replacement snapshot with its own check time. Compare accepted IDs and prices with the previous result. Drop unavailable rows from the displayed set even if they were accepted earlier. Review quarantine reasons before considering any reinstatement. An event ending at the check instant is over. Sydney times use an explicit local offset to distinguish the two occurrences of a repeated hour.

For monthly library fees, record `monthly_access` as `"full"` for all opening hours or as an object such as `{"slot":"8 hours per day"}` for limited access. Omission or null means unknown. Never infer entitlement from venue hours. Omit access for day and shift fees. Include one `fields.monthly_access` evidence reference only when access is known. The reviewed snapshot must match the entire restriction. Unknown prices still require field coverage.

Conflict checks ignore standard Unicode variation selectors in names, venues and locality labels. Known Delhi locality aliases also match single hyphens in place of spaces. The comparison leaves submitted labels intact. A rejected byte or bytearray ID still flags another row with the same decoded ID for review.

Supply original HTTP or HTTPS address text for candidate sources, review snapshots and event cancellation links. Include the scheme, two slashes and a host. Raw spaces, control characters, backslashes, user information and byte strings are rejected. Use percent encoding for spaces in paths. Candidate sources and snapshots also accept an already parsed `HttpUrl` for model round trips. A parsed object cannot reveal repairs made before submission. Invalid records still count when checking for conflicts. The offline checker never fetches these addresses.

Sydney event starts and ends must fall on whole seconds. Nonzero fractions are rejected before conversion, including fractions smaller than a microsecond. An unavailable notice with an unresolved start holds the matching series for review. Checked, expiry and review timestamps retain their existing precision.

Event status `scheduled` leaves ticket availability unknown. Use `sold_out` for a confirmed sellout. Like cancelled and disputed events, these occurrences are excluded even with complete evidence. A malformed sellout notice identifying a series blocks that series pending review.

Private files live outside the checkout. Keep the field-level permission review and cancellation lookup URL there, under the opaque reference `evidence:<slug>`. Screen only the minimal facts in a dictionary. A reference has a syntax check, not a lookup. Never treat it as proof by itself.

Collision checks use stable IDs or normalised names and localities. Events also use venue and start instant. A malformed cancellation with a recognisable series blocks its whole series pending review. Changed names or missing identity fields require separate manual resolution. Review different plans at a single library together.

Offline catalogue checks for Delhi study libraries and Sydney events. Requires Python 3.12 or 3.13 and uv.

From `backend` run `uv sync --locked`, then `uv run pytest`, `uv run ruff check` and `uv run ruff format --check`.

Pass a complete batch of dictionaries to `catalog.screen` with an offset-aware clock and a positive maximum age. See the fictional records in `backend/tests/test_catalog.py`. The result contains candidate models and quarantine row numbers with reasons. Recheck before display. Review duplicates together. Times use explicit offsets, with event times in Sydney local time. Unknown prices use null. Zero means free. Amounts are integer minor currency units.

Keep source material, evidence, identifiers for real people, reports and operational records outside this repository in private storage. Use synthetic fixtures only. A rights reference must identify a private review covering each field, its provenance and permitted uses. Screening cannot establish permission, confirm a business contact or verify a venue. No record is approved for public use by this library. Do not expose the internal models directly through a public API.

### Comparing a snapshot with private reviews

From `backend`, call `audit.audit_snapshot(rows, reviews_by_id, now=clock, max_age=window)` in memory. Supply the complete candidate snapshot, including cancellations and conflicting records. The audit screens all rows before matching reviews. It returns one-based matched row numbers and issues without copying listing values into the result.

Key the separate review dictionary by listing ID. Each value contains the following fields.

- `snapshot` holds a separate copy of the candidate dictionary as reviewed. Normalised model values must still match, including the source, rights basis, reference, price and check dates.
- `fields` maps every candidate field except `id`, `source`, `rights_ref`, `rights_basis`, `checked` and `expires` to the candidate's evidence reference. Include unknown prices. Omit `monthly_access` when unknown. This format supports one evidence record covering all those fields.
- `reviewed` and `until` are offset-aware timestamps. The review must be at least as recent as the candidate check, and the end is exclusive. Set `withdrawn` to the Boolean `false` only while the review remains in effect.
- Events require a `cancellation_url` using HTTP or HTTPS without credentials. Omit this key for libraries.

See `tests/test_audit.py` for fictional examples. Keep the underlying field-by-field evidence private. This consistency check cannot establish that a review is genuine or a URL is current. It does not fetch URLs, update the preview or authorise publication.
