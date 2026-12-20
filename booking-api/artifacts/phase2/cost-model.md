# Phase 2 cost and capacity model

This model enumerates incremental operations without claiming an Azure currency amount. Phase 1A left the relevant production meters, region, plan grants and Graph authorization unresolved. Rates are therefore explicit inputs for a reviewer to fill from the approved Azure bill/API and tenant licensing. No production price or meter was queried or assumed here.

## Local workload measurements

The exact benchmark environment and measurements are in `local-benchmark.json`: Node v22.22.3 on Windows; 50 measured PDF generations after 5 warmups; 42,028 bytes/four pages; median 15.39 ms; p95 19.68 ms; process RSS high-water increase 36.64 MB. Each per-recipient email includes one same PDF attachment. PDF generation does not write to disk in production. The sample PDF is retained solely as a local review artifact.

A representative versioned JSON snapshot was 4,106 UTF-8 bytes before SQL row and index overhead. At the 20/day acceptance ceiling, no more than 600 new submissions can be accepted in any 30-day period. Raw snapshot payload at that ceiling is approximately 2.46 MB/month before SQL row/index/retention overhead. Since no retention period is specified in this implementation, capacity sizing should include retained rows until policy is approved.

## Incremental counts

Per accepted submission: one SQL atomic-create batch, one IP rate-limit consume against the existing rate-limit store, one queue send, and one worker delivery. The worker uses one SQL row lookup, two independent conditional notification claims, up to two independent status writes, two Graph sends, and one in-memory PDF generation. Portal list views use two SQL reads per page; portal status changes use one SQL update; a PDF download uses one SQL lookup plus one in-memory generation.

| Month | Accepted (real max ≤600) | SQL create batches | Initial worker SQL upper bound | Queue sends | Queue receives + deletes | Graph sends, initial / max attempts |
|---:|---:|---:|---:|---:|---:|---:|
| 0 | 0 | 0 | 0 | 0 | 0 | 0 / 0 |
| 100 | 100 | 100 | 500 | 100 | 100 / 100 | 200 / 600 |
| 500 | 500 | 500 | 2,500 | 500 | 500 / 500 | 1,000 / 3,000 |
| 600 (cap) | 600 | 600 | 3,000 | 600 | 600 / 600 | 1,200 / 3,600 |
| 1,000 (not admissible in 30 days) | 600 max | 600 | 3,000 | 600 | 600 / 600 | 1,200 / 3,600 |
| 5,000 (not admissible in 30 days) | 600 max | 600 | 3,000 | 600 | 600 / 600 | 1,200 / 3,600 |

“Initial worker SQL upper bound” is five SQL round trips per accepted notification when both claims and both status writes succeed. Notification retries can add no more than four SQL statements and four Graph sends per accepted submission in the extreme case where each recipient reaches three attempts. Portal visits and recovery republishing are excluded.

The existing five-minute recovery timer continues at its current schedule (nominally 8,640 runs per 30 days). One existing SQL batch now includes the assessment recovery scan/update. There is no added timer. Queue receive/delete counts describe successful Functions-trigger deliveries; retries and poison-message handling depend on the existing host configuration.

## Price formula to complete after activation gates

For verified monthly quantities `Qsql`, `Qqueue`, `QfunctionGBs`, and `Qgraph`, and applicable current region-specific prices `Psql`, `Pqueue`, `PfunctionGBs`, and `Pgraph`:

`Incremental monthly cost = Qsql × Psql + Qqueue × Pqueue + QfunctionGBs × PfunctionGBs + Qgraph × Pgraph`.

Apply included grants/free quantities before multiplying. Keep existing database and Function base costs out of the incremental amount; include only measured marginal usage. If the Basic 5 DTU database remains at a fixed tier with no metered query charge, its incremental monetary usage may be zero while added storage/DTU contention still needs capacity review. Graph may have no per-message meter under the tenant license; authorization and license still need confirmation.

The current $/GB-second figure found during Phase 1A applied to a different/existing plan indication and was not confirmed for the deployed Function plan. It is intentionally not used. Azure pricing, region, actual deployment plan, Graph licensing, ingress traffic charges and monthly accepted volume must be confirmed before asserting whether the A$5/month target is met.
