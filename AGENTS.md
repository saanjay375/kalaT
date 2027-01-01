# Development and review

For authorised CityTau development, raise and merge pull requests autonomously after completing the review rounds below. Confirm the reviewed head still matches, read all required checks and resolve outstanding review feedback before merging. Never bypass repository protections. Recheck changes made after review. PR authority does not include production deployment.

Keep this repository fixture-only. Do not commit raw records, evidence, internal plans, secrets or proprietary code. Use only standard GitHub-hosted runners for CI. Do not deploy from a development change.

Build the change with tests and documentation. For UI changes, exercise the production build including navigation, narrow screens at 375px, slow and failed responses.

Run two review rounds. Each round has two full passes covering requirements, integration, edge cases, regressions and documentation. Collect findings during each pass, fix them, test the affected behaviour and verify the round's fixes. Add regression coverage for reported issues. After both rounds run the complete suite on the final commit and inspect the results before any PR or merge. Record evidence privately.
