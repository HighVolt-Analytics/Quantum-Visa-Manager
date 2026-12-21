# Phase 3 continuation notes

## Feature flags

| Mode | `LEDGERLINE_CALCULATOR_ENABLED` | `LEDGERLINE_CALCULATOR_PROCESSING_ENABLED` | `LEDGERLINE_CALCULATOR_EMERGENCY_STOP` | Expected behavior |
|---|---|---|---|---|
| Initial deployment | false/unset | false/unset | false | submissions 404; no assessment recovery query; legacy enquiry recovery runs |
| Normal | true | true | false | accept and process calculator requests |
| Graceful shutdown | false | true | false | reject new submissions while existing assessments drain |
| Emergency stop | false | false | true | reject submissions and queue processing pauses; queued/persisted work remains in SQL/queue for recovery after re-enable |

Do not purge queue messages or assessment rows during shutdown. The worker throws while processing is disabled so the queue host retries/retains the message under its configured visibility and poison-message policy. Persisted rows remain eligible for the existing recovery timer when processing is re-enabled. Recovery is disabled by default and uses the existing timer only.

## SQL integration readiness and local Docker diagnosis

The actual SQL integration suite is pending: the observed Docker error was `failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine ... The system cannot find the file specified`. No SQL Server instance was found through Docker because the engine endpoint is absent. No Azure database was contacted.

Read-only diagnostics for Windows PowerShell:

```powershell
Get-Command docker -ErrorAction SilentlyContinue
Get-Service com.docker.service -ErrorAction SilentlyContinue | Select-Object Name, Status, StartType
 docker context ls
 docker context show
 docker info
 wsl --status
 wsl --list --verbose
 Get-Service MSSQLSERVER -ErrorAction SilentlyContinue
 Get-Service 'MSSQL$*' -ErrorAction SilentlyContinue
```

If Docker Desktop is installed but the daemon is stopped, an administrator or the user should start Docker Desktop and select its Linux engine/context. No restart or Windows feature change was performed. Then create an isolated SQL Server container using an approved local image/license, create a disposable database whose name includes `phase3_test`, apply `sql/002_opportunity_assessments.sql`, and run the repository integration command. Never set the test connection string to production.

## SQL review and limits

The QVM SQL now parameterizes the global and per-recipient limits; values are accepted only as integers within 1–100 and 1–10, with defaults 20 and 3. Existing per-IP configuration remains 10/hour. Atomic create continues to serialize using a date-scoped `sp_getapplock` and transaction. Idempotency conflicts are checked against normalized name, company, email, and model inputs and return only a generic 409.

The migration is additive and idempotent at table-creation level. It needs SQL Server `CREATE TABLE`/`CREATE INDEX` rights for migration execution; runtime identity requires the existing insert/select/update rights plus execute permission for `sys.sp_getapplock` (verify in the isolated database). Snapshot payload benchmark: 4,106 bytes for a representative case. Existing migration has created-time, recipient/day, and status/recovery indexes; SQL Server index/locking performance remains pending real SQL execution. Retention is not implemented; policy must be chosen before production accumulation.

## Cost model inputs and formulas

The configured Flex instance memory is 2,048 MB = 2 GiB. Flex on-demand price uses two components and shared subscription grants. Microsoft documents 250,000 executions and 100,000 GB-s monthly free grants for Flex on-demand; the applicable regional/local-currency unit rate and grant availability must be verified in the subscription. No Always Ready baseline is included.

Representative incremental quantities (monthly; accepted message gets one submission execution and one worker execution; OPTIONS are separate HTTP executions):

| Traffic case | Submission HTTP | Worker | Queue send/receive/delete baseline | Graph sends baseline | PDF generations (worker only) |
|---|---:|---:|---:|---:|---:|
| 0, calculator fully disabled | 0 | 0 | 0 | 0 | 0 |
| 0, processing enabled, no backlog | 0 | 0 | 0 | 0 | 0 |
| 100 accepted | 100 | 100 | 100 / 100 / 100 | 200 | 100 |
| 500 accepted | 500 | 500 | 500 / 500 / 500 | 1,000 | 500 |
| 600 accepted (30-day cap) | 600 | 600 | 600 / 600 / 600 | 1,200 | 600 |
| 10,000 rejected public requests | 10,000 | 0 | 0 | 0 | 0 |
| 100,000 rejected public requests | 100,000 | 0 | 0 | 0 | 0 |
| 1,000,000 rejected public requests | 1,000,000 | 0 | 0 | 0 | 0 |

For requests that reach the application, assumed 2 GiB instance duration is 0.25 seconds per HTTP request (0.5 GiB-s each), 2 seconds per worker delivery (4 GiB-s each; deliberately includes cold/network allowance, not the 15 ms PDF-only measure). That yields HTTP/worker GB-s of 450 for 100 accepted, 2,250 for 500, 2,700 for 600; rejected volumes use 5,000 / 50,000 / 500,000 GB-s respectively. These are planning assumptions to replace with Azure Monitor measurements. Requests blocked before Function execution by upstream network controls would have zero Function executions, but this app-level design cannot prevent invocation billing.

Every valid-form submission executes the existing per-IP Table fixed-window counter: normally one read plus one create/update (2 transactions), with contention retries bounded by existing code. Invalid origin/content-type/body rejected before the rate limiter uses zero Table operations; valid same-origin rejected traffic uses approximately 2 operations/request. Thus abuse cases estimate 20,000 / 200,000 / 2,000,000 Table transactions. Turnstile calls, if completed after the rate limit, add external network work but no Azure meter assumed here.

Accepted traffic adds 1 queue send and host receive/delete. Retries add up to 2 extra Graph requests per recipient and corresponding SQL claim/status calls. Poison-message deliveries are host-config dependent. Queue polling has no discrete request count available from current host telemetry; obtain it from Storage metrics. Existing recovery timer invocations are excluded. With calculator processing enabled but zero backlog, the separate calculator SQL recovery query executes on each existing five-minute tick; at 30 days that is up to 8,640 query batches. With processing disabled it is zero. This recovery query adds no Function invocation beyond the timer already running.

PDF attachments are Base64, expanding the measured 42,028-byte PDF to about 56,040 bytes before JSON/MIME overhead. One identical attachment goes to each recipient. PDF regeneration from the portal has one SQL lookup and one PDF generation per click; list page has two SQL statements and bounded page size 100. Include those observed counts as `Npdf` and `Nlist`.

Use the complete formula: `FlexCost = max(0, executions - sharedFreeExecutions) × pricePerExecution + max(0, GBs - sharedFreeGBs) × pricePerGBs`; `Storage = queue class operations × class rate + table transactions by operation tier × tier rate + retained SQL storage under existing Basic 5 DTU (no per-query line item; DTU headroom is the constraint) + bandwidth GB × egress rate + NAT processed GB × NAT rate + telemetry GB × ingestion rate`. Shared-free-grant scenario sets available grants to residual monthly subscription grants; exhausted scenario sets both residual grants to zero. This brief does not supply region, agreement price, grant usage by other apps, NAT route, telemetry retention/ingestion price, or actual bandwidth. No currency total is asserted.

## Remaining prerequisites

This continuation still needs real isolated SQL integration execution, actual per-user staff identity support for PDF retrieval limits, production meter confirmation, and Azure Monitor values for worker duration, queue polling, telemetry, bandwidth and NAT. No new fixed-cost service is proposed.

## Executable isolated SQL suite

`test/integration/opportunityAssessmentSql.test.js` uses the real `OpportunityAssessmentStore` against SQL Server, applies the migration, and checks concurrent 20/day and 3/recipient enforcement, duplicate idempotency replay, application-lock presence, transaction rollback, and concurrent recipient claims. It is **prepared but not run** because no SQL engine is available. It requires a fresh isolated database named e.g. `highvolt_phase3_test`; it must never target production.

PowerShell commands after Docker Desktop is repaired and a disposable SQL Server is running:

```powershell
cd C:\Users\Welcome\.codex\worktrees\phase2-qvm\booking-api
$env:PHASE3_SQL_TEST_CONNECTION_STRING = 'Server=localhost,1433;Database=highvolt_phase3_test;User Id=sa;Password=<local-test-password>;Encrypt=False;TrustServerCertificate=True'
npm run test:sql
Remove-Item Env:PHASE3_SQL_TEST_CONNECTION_STRING
```

Use a local-only secret; do not put it in shell history in a shared environment. The suite checks the database name before applying the migration and deletes its test rows. It has not been executed, so transaction and lock semantics are not certified yet.
