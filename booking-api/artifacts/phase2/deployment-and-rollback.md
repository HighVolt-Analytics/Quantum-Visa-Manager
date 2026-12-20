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
