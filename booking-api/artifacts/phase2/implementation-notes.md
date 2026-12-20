# Phase 2 implementation notes

## Safety and scope

All work is in isolated local worktrees based on the verified remote `main` baselines. No production resource, Azure setting, database, deployment, or real recipient was accessed or changed. The calculator feature flag is `LEDGERLINE_CALCULATOR_ENABLED`; its default is disabled. A separate local placeholder config is emitted at frontend build time.

The additive SQL script is `sql/002_opportunity_assessments.sql`. It is intentionally unexecuted. Apply it before the backend revision because the existing recovery timer query now scans the new table. No function/timer was added. Existing Ledgerline database, Azure Function app, notification queue, timer, Graph sender, and Enquiries portal are reused.

## Implemented behavior

- Server validates and recalculates calculator inputs; it ignores client-provided results and stores an immutable model-versioned JSON snapshot.
- SQL serializes accepted submissions per UTC day using an application lock, then checks the global limit of 20 and keyed recipient limit of 3 in that same transaction. The existing per-IP rate limiter is also applied.
- The existing notification queue carries a versioned assessment identifier. The existing recovery timer republishes pending messages and marks stale `sending` outcomes `unknown`.
- One PDF is generated in memory from the stored snapshot. It is attached to independent customer and `arup@highvolt.tech` Graph messages and is never persisted. Portal PDF downloads authenticate first and regenerate the PDF from the stored snapshot.
- Each recipient has independent status, retryable flag and attempt counter. Only definite retryable outcomes can be automatically retried, with a maximum of three attempts and backoff. Ambiguous Graph results become `unknown` to avoid duplicate mail.
- PDF output is capped at 1 MiB. Submission JSON is capped at 12 KiB.

## Local PDF benchmark

See `local-benchmark.json`. On Windows / Node v22.22.3, 50 measured local generations after 5 warmups produced a four-page 42,028-byte PDF. Median duration was 15.39 ms; p95 was 19.68 ms (range 13.66–21.49 ms). The process RSS high-water increase across the run was 36,642,816 bytes. That memory value includes Node/PDFKit/runtime allocations across the process and is not a per-request isolated heap measure. No SQL, queue, Graph, or Azure calls were made. PDF buffers were held only in memory then discarded.

## Operation counts and cost model

Counts below are code-path estimates per accepted submission, not Azure billing meter observations:

| Path | SQL round trips | Queue operations | Graph sends | PDF |
|---|---:|---:|---:|---|
| Accepted submission | 1 atomic insert | 1 send | 0 | 0 |
| First notification worker run | 1 lookup + 2 claims + up to 2 outcome updates = 3–5 (normally 5) | 1 receive + 1 delete by Functions runtime | 2 independent sends | 1 generated in RAM |
| Authorized portal list | 2 | 0 | 0 | 0 |
| Authorized PDF download | 1 lookup | 0 | 0 | 1 generated in RAM |
| Existing recovery timer | 1 combined SQL batch every existing 5-minute schedule | sends only for rows needing recovery | 0 | 0 |

The worker makes 5 SQL calls when both email claims and outcomes succeed; if a claim cannot be obtained it makes fewer. Automatic email retries can add at most 2 further claims, 2 status writes, and 2 Graph sends per recipient after the first attempt. The existing timer frequency remains unchanged (nominally 8,640 invocations per 30 days), so that baseline timer cost is not newly introduced. The recovery SQL batch now includes a scan/update over the assessments table; this adds SQL work on existing timer invocations.

| Accepted submissions/month | Atomic assessment inserts | First-run worker SQL (upper bound) | Queue sends | Queue receives/deletes | Graph sends (no retry / max retry) |
|---:|---:|---:|---:|---:|---:|
| 0 | 0 | 0 | 0 | 0 | 0 / 0 |
| 100 | 100 | 500 | 100 | 100 / 100 | 200 / 600 |
| 500 | 500 | 2,500 | 500 | 500 / 500 | 1,000 / 3,000 |
| 1,000 | 1,000 | 5,000 | 1,000 | 1,000 / 1,000 | 2,000 / 6,000 |
| 5,000 | 5,000 | 25,000 | 5,000 | 5,000 / 5,000 | 10,000 / 30,000 |

The table excludes portal activity, rejected requests, idempotent replays, and recovery requeues; it gives a transparent operation count rather than a bill. The deployed Function plan and its included grants, exact SQL meter/region, queue transaction price and Graph licensing/authorization were not production-verified in Phase 1A. Therefore an exact currency total would be invented. Compute the incremental monthly estimate as:

`SQL billable units × verified SQL unit price + queue transactions × verified queue transaction price + incremental Function GB-s/executions × verified plan price + any metered Graph license cost`.

Use the measured local PDF duration and memory above as workload inputs, then replace local estimates with Azure Monitor and billing meter data after an approved non-production canary. The A$5/month target remains a production cost gate, not a verified result. At 5,000 accepted requests the global 20/day ceiling makes a single UTC day impossible to exceed, so the monthly row represents many days.

## Deployment sequence (instructions only)

1. Confirm production pricing, Graph delegated/application authorization, sender identity, public ingress/origin/Turnstile settings, and final cost gate.
2. Review and approve the three PRs. Do not deploy while the feature flag remains in an unknown state.
3. Back up and review the target Ledgerline Basic 5 DTU schema, then apply the additive migration to that existing database. The migration is not run by this project.
4. Deploy the QVM backend revision; confirm the existing recovery timer can query the new table and the existing queue worker handles the versioned message.
5. Deploy the portal proxy/UI and frontend runtime config with the API base and public Turnstile site key. Keep `LEDGERLINE_CALCULATOR_ENABLED` unset/false.
6. Validate with mocks or an explicitly approved non-production environment: quotas under concurrency, independent recipient states, no persisted PDFs, portal authorization, max PDF size, and observed cost.
7. Only after separate activation approval, set the feature flag and verify monitoring. This project did not change Azure settings or enable it.

## Local verification

- QVM booking-api: 176/176 tests pass; syntax check passes for 61 files; ESLint passes.
- Ledgerline calculator model: 25/25 tests pass. Vite production build succeeds; Vite reports the existing overall bundle is above its 500 kB advisory threshold.
- Enquiries portal: 33/33 tests pass; lint and production build pass.
- Samples: `sample-opportunity-assessment.pdf`, `sample-customer-email.txt`, and `sample-internal-email.txt` use fictional details and were generated locally. No messages were sent.

## Remaining production gates

Pricing and exact meter, Graph production authorization/sender, public ingress and security configuration, and approval of actual cost remain unresolved activation gates. Development used mocks for external services. No PR was merged, no deployment or database migration was executed, and no production settings or customer mail were touched.
