# Phase 3 deployment and rollback instructions (not executed)

## Flag matrix

| Mode | Submission | Processing | Emergency stop | Result |
|---|---|---|---|---|
| Initial deployment | false/unset | false/unset | false | public route disabled; no assessment recovery SQL; existing enquiry recovery continues |
| Normal | true | true | false | accept and process assessments |
| Graceful shutdown | false | true | false | stop new intake; drain persisted work and queue |
| Emergency | false | false | true | stop intake and calculator work; keep queue messages and SQL rows for later recovery |

## Deployment

1. Confirm Graph authorization/sender and current sender-mailbox access, production region and rates, subscription shared Flex grants, ingress/Turnstile settings, and the actual Function plan memory configuration.
2. Review and back up the existing Ledgerline Basic 5 DTU database schema. Apply `sql/002_opportunity_assessments.sql` to that existing database only after explicit production approval. This migration is additive and rerunnable; it adds the assessment table/columns/indexes. Never create a replacement database or upgrade the tier.
3. Deploy QVM PR #49. Keep all calculator flags false initially. Confirm ordinary enquiry notification and recovery still operate with no assessment table reference when processing is false.
4. Deploy portal PR #14 and Ledgerline PR #64 with existing API base, portal token, and public Turnstile site key configuration. No new resource, timer, storage account, networking, WAF or paid service is required.
5. In a separately authorized non-production validation, exercise limits, Graph outcomes, recovery and billing telemetry. Enable processing first while submissions stay false if accepted backlog exists; only then consider enabling submissions after all gates pass.

## Rollback

1. Set submission false immediately. For graceful drain, leave processing true. For abuse/resource emergency, set processing false and emergency stop true; do not delete queue messages or assessment rows.
2. Revert the QVM/portal/frontend code to the reviewed prior deployment. Keep the additive SQL table and columns: previous code ignores them. Do not drop the table during rollback because that would destroy accepted assessments.
3. After resolving the cause, redeploy the compatible QVM version, set processing true to resume persisted work through the existing recovery timer, then independently decide whether to reopen submissions.
4. Preserve logs and billing metrics for review. No automated rollback or resource changes were executed in Phase 3.

## Monitoring and financial controls

Use existing Function executions and duration, memory, queue enqueue/dequeue/dequeue-count/poison metrics, Table transactions, SQL DTU and storage, Application Insights ingestion, network egress/NAT metrics, and Graph response/429/5xx logs. Compare actual quantities with `cost-model.md`; apply the subscription’s remaining shared grants before regional meter rates. The 20/day and 10/hour limits reduce normal application workload but are not a hard Azure spending cap. Public direct Function ingress can still incur invocation, telemetry and network charges; emergency response is to disable submissions and processing flags, then use existing platform access controls under separately approved operations.

## Unverified deployment blockers

Production Graph application/delegated permissions and sender authorization, subscription/regional Flex and storage prices, residual shared grants, actual NAT/egress route, Application Insights ingestion and production load/concurrency remain to be confirmed. The local SQL integration test must pass against a dedicated disposable SQL Server database before database deployment approval.

## Local SQL Server and Azurite commands

After Docker Desktop's Linux engine is running, from PowerShell:

```powershell
# SQL Server 2022 Developer container; local/synthetic only
$env:PHASE3_SA_PASSWORD = 'Replace-With-Local-Only-Strong-Password!7'
docker run --name phase3-sql --rm -e ACCEPT_EULA=Y -e MSSQL_PID=Developer -e MSSQL_SA_PASSWORD=$env:PHASE3_SA_PASSWORD -p 1433:1433 -d mcr.microsoft.com/mssql/server:2022-latest
docker exec phase3-sql /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P $env:PHASE3_SA_PASSWORD -C -Q "CREATE DATABASE highvolt_phase3_test"
cd C:\Users\Welcome\.codex\worktrees\phase2-qvm\booking-api
$env:PHASE3_SQL_TEST_CONNECTION_STRING = "Server=localhost,1433;Database=highvolt_phase3_test;User Id=sa;Password=$env:PHASE3_SA_PASSWORD;Encrypt=False;TrustServerCertificate=True"
npm run test:sql
```

The integration runner splits the SQL file on standalone `GO` lines and executes each batch separately. The SQL test-name pattern selects the SQL parent test; Node runs its nested assertions with that selected parent. A missing SQL connection causes an explicit skip, not a pass.

For existing Azurite integration tests, start the repository-pinned emulator in a second terminal:

```powershell
cd C:\Users\Welcome\.codex\worktrees\phase2-qvm\booking-api
npx azurite --silent --location .\.azurite --debug .\.azurite\debug.log
```

Then run in the first terminal:

```powershell
npm run test:integration
```

Stop the local container with `docker stop phase3-sql` (or let `--rm` remove it on stop). All records/database names are synthetic. Never set `PHASE3_SQL_TEST_CONNECTION_STRING` to production.

## Frontend parity review evidence

`public/opportunity-calculator/model.js` retains the deployed page's 160-hour month, 8-hour workday, 20,000 invoice cap, 80% default reduction, country costs/subscriptions/variable invoice costs, annualization, ROI, FTE and cost-reduction formulas. Country config is AU/AUD, US/USD, SG/SGD and IN/INR; frontend regression tests cover each and zero-volume behavior. Backend model tests independently compare formulas, validate all four country/currency pairs and bounds. The existing page retains Copy my results, Book a call, calculator controls and the report content through section 05. Lead retry retains the idempotency key for identical details and rotates it if contact/calculator details change; the Turnstile client prepares, expires/resets and refreshes tokens before retry. Feature-disabled runtime/API responses show a disabled/unavailable state and do not claim that email has already been sent; acceptance says the request is queued/accepted.

The report PDF's sections through 05 are asserted by its generator's versioned section manifest and are included in the four-page sample PDF. The additional backend test above-the-UI model is a duplicate implementation, so regression tests provide formula parity evidence; they do not substitute for a live production browser screenshot.

## Final local verification (2026-12-21)

- Unit suite: 182/182 passed.
- `npm run test:sql`: 10/10 including a fresh synthetic database, migration rerun, quota concurrency, slot concurrency, lease expiry/release, and rollback.
- `npm run test:integration`: 16/16, combining the repository's Azurite tests and isolated SQL integration; no skips/cancellations.
- Lint and syntax check passed.
- PDF cross-instance capacity is two SQL-coordinated leases; generation-failure release and interruption expiry are covered.
- Test database names are generated as `highvolt_phase3_test_*`; the suite applies migration twice and drops the synthetic DB. SQL password was held only in the local PowerShell process environment.
- Graph calls remain mocked; no customer email was sent.

## Remaining production blockers

Graph tenant permission/sender validation, production subscription/region pricing and shared-grant evidence, ingress and production billing evidence, and separately authorized production validation remain. No SQL production migration, Azure setting change, merge, or deployment occurred.
