# Ledgerline executive HTML assessment notifications

## Implementation

The calculator submission and five minute notification recovery timer already enqueue the same version 1 envelope:

```json
{"type":"opportunity_assessment","version":1,"assessmentId":"<assessment UUID>"}
```

The worker now accepts that exact three-field schema. Ordinary `{ "enquiryId": "..." }` messages remain on the existing enquiry path. When calculator processing is disabled or the emergency stop is set, the worker acknowledges a calculator message without sending mail. The accepted assessment remains in SQL as pending, and the existing recovery timer can enqueue it after processing is enabled. Ordinary enquiry recovery remains active in either state.

Calculator notifications use the versioned `ledgerline-executive-html-v3` renderer. The customer and Arup receive distinct Graph messages with `body.contentType = HTML`. There are no attachments and no worker PDF generation. The authenticated staff PDF endpoint and historical PDF generator remain in place. Rendering uses the assessment snapshot saved at acceptance; it does not recalculate historical input values. New snapshots retain `reportTemplateVersion` from the PDF generator, and legacy snapshots continue to regenerate through the existing PDF code. No SQL migration is needed.

The HTML maps values directly from `calculateOpportunity`: monthly and annual current/projected costs, gross value, subscription, net opportunity, ROI, cost reduction, hours, days, FTE, waiting periods, sensitivity values and break-even outputs. It rejects missing, non-finite or unsupported financial values instead of formatting a fallback zero. When a valid selected reduction is absent from the six stored sensitivity points, the email shows the historical comparisons as saved and labels the selected reduction unavailable; it does not interpolate or invent values. Unit pricing retains up to two fractional digits, including the Australian A$0.25 per-invoice charge. The public calculator HTML was fetched and its booking link verified as `https://www.quantumledgerline.com/book-demo`; that page returned HTTP 200. The customer variant contains no portal link or internal lead fields. Both variants retain the original model assumptions and disclaimers.

The safe operational logger allowlist includes `templateVersion`. It does not allow customer names, company names, email addresses, assessment snapshots, HTML, tokens or arbitrary fields. Snapshot parsing, snapshot validation, subject construction and deterministic rendering are all inside the recipient-specific render failure handler; a malformed snapshot marks that recipient failed and does not stop the other recipient from being claimed and processed.

## Local validation

All sample data is synthetic. Generate the two HTML samples and browser images with:

```powershell
cd booking-api
npm ci
npm run preview:assessment-email
npm run visual:assessment-email
```

The visual script uses Chrome DevTools device emulation at 1440, 768, 640, 430, 375 and 320 px, saves full-page PNGs beside the sample HTML, and fails if the document scroll width exceeds the emulated viewport. Chromium screenshots establish browser layout only; they do not prove exact rendering in Outlook desktop, Gmail, or other mail clients. External links and Graph delivery were not contacted by these preview commands.

The refreshed HTML previews and screenshots are synthetic. Both preview HTML files are under 80 KB (customer 39,161 bytes; Arup 35,936 bytes). The browser script rendered both variants at 1440, 768, 640, 430, 375 and 320 px with no measured horizontal overflow. Screenshots are saved as `<audience>-assessment-<width>.png`; `screenshots.json` contains the viewport and document-width checks. The synthetic sample snapshots include the PDF report template version.

The measured local Node benchmark (`node scripts/benchmark-assessment-email.mjs`, 1,000 synthetic renders) recorded:

| Measurement | Result |
| --- | ---: |
| Median render duration | 2.344 ms |
| p95 render duration | 3.295 ms |
| Maximum observed duration | 23.036 ms |
| Largest HTML body | 39,161 bytes |
| Largest Graph JSON request body | 40,487 bytes |
| Node process RSS change across the benchmark | 74,268,672 bytes (about 70.8 MiB) |

RSS is process-level change across a loop of 1,000 renders, not a per-render allocation measurement. Runtime and memory will vary by Function host and load. Neither Graph nor Azure billing was exercised by this benchmark. The SQL and full Azurite suites were run locally against an isolated disposable SQL database and the integration runner's own Azurite instance: SQL 11/11 and full integration 17/17 passed. The SQL test seeded synthetic content and invoked the actual queue entry point with the same three-field recovery message contract and mocked Graph delivery; two independent HTML sends and both SQL status timestamps were verified. The production assessment row and production queue were not accessed.

## Consumption model

No service, tier, queue, timer, or storage resource is added. The current SQL Basic 5 DTU database, Flex Consumption Function, existing queue, existing five-minute recovery timer, managed identity and Graph integration remain the runtime dependencies. Automatic PDF generation and PDF transfer are removed from the worker.

Normal processing uses one atomic SQL submission operation, one queue message, one worker lookup, two recipient claims, two recipient status updates, and two Graph send requests per accepted assessment. The 3-attempt per-recipient policy bounds normal retry work. SQL status ambiguity and Graph unknown outcomes remain terminal for automatic resend. The existing recovery timer adds one calculator backlog query per run while calculator processing is enabled: 8,640 reads in a 30-day month at the current five-minute cadence. These are SQL operations, not a new timer or resource.

| Accepted assessments/month | Normal SQL operations | Normal queue messages | Graph sends | Approx. HTML request bytes* |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 600 | 100 | 200 | 6.9 MB |
| 500 | 3,000 | 500 | 1,000 | 34.3 MB |
| 600 | 3,600 | 600 | 1,200 | 41.2 MB |

\* Uses the measured largest Graph JSON body of 34,314 bytes for each recipient; excludes protocol headers and any retries. At the three-send-attempt limit, upper bounds are 1,300 / 6,500 / 7,800 SQL operations, 300 / 1,500 / 1,800 queue messages and 600 / 3,000 / 3,600 Graph sends for the same volumes. This retry bound assumes one queue delivery per attempt cycle; Azure queue redelivery after an interrupted worker is separate and depends on host queue policy.

The incremental monthly dollar amount cannot be verified from the available local environment. Azure regional Flex execution, memory-time, queue transaction and data transfer rates, current account allowances and current SQL billing evidence have not been supplied or queried. The consumption formula is:

```text
incremental cost = billable Function GB-seconds Ã— current regional rate
                 + queue transactions Ã— current storage rate
                 + metered data transfer Ã— current rate
                 + any incremental SQL tier charge (expected $0 at the retained tier)
```

Graph / Exchange service licensing is existing. No claim that variable cost is below A$5 is made without billing meter evidence. Fixed-cost change from this code is $0.

## Feature flags

| `LEDGERLINE_CALCULATOR_ENABLED` | `LEDGERLINE_CALCULATOR_PROCESSING_ENABLED` | `LEDGERLINE_CALCULATOR_EMERGENCY_STOP` | Effect |
| --- | --- | --- | --- |
| not `true` | any | any | Calculator submission endpoint stays disabled; ordinary enquiries continue. |
| `true` | not `true` | any | Submissions may be accepted, calculator queue work is acknowledged and left pending in SQL; ordinary enquiries continue. |
| `true` | `true` | `true` | Calculator processing pauses and accepted rows remain recoverable; ordinary enquiries continue. |
| `true` | `true` | not `true` | Customer and Arup HTML notifications are sent independently. |

Flags above describe existing configuration behavior. This PR changes no Azure setting.

## Deployment and rollback

Deployment requires review and an approved production window. No command below was run during this work.

1. Confirm existing `support@highvolt.tech` managed-identity Graph authorization, external customer recipient behavior, the configured internal portal URL, production queue settings and billing rates with the relevant owners.
2. Deploy the reviewed backend PR through the existing Booking API v2 workflow. Do not change the retained SQL tier, create infrastructure, or run a migration.
3. Keep calculator processing paused while verifying worker startup, ordinary enquiry recovery, safe HTML content type and absence of attachments with synthetic or explicitly approved test data.
4. Confirm the three-field message contract and both independently recorded recipient outcomes in approved telemetry. Confirm current billing meter baselines.
5. Activate calculator processing only through the separately approved feature-flag change. Review the first real accepted assessment through the existing staff portal and confirm recipient outcomes.

To pause calculator work, set the existing emergency stop or processing flag to its disabled state through the approved Azure change process. Paused messages are acknowledged; pending SQL rows are not deleted and can be picked up by the recovery timer after reactivation. Ordinary enquiries keep running.

For code rollback, revert the reviewed deployment commit and release that revert through the existing Booking API v2 pipeline:

```powershell
git revert <reviewed-deployment-commit>
git push origin main
```

Keep the emergency stop enabled until the prior package is live and its health and ordinary enquiry checks pass. Do not delete pending assessment rows. The prior worker may send its historical PDF notification for a pending assessment when processing resumes; confirm the intended message format before reactivation.

## Production activation evidence still needed

- The user has confirmed existing Exchange managed identity Application Mail.Send authorization is in scope for `support@highvolt.tech` and out of scope for Arup's mailbox. No permission change is proposed. A controlled production send remains an activation check.
- Approved external-recipient delivery and HTML compatibility evidence for customer mail.
- Live values and ownership for the Function processing flags and the configured `BOOKINGS_PORTAL_BASE_URL` deployment state.
- Azure billing meter prices and remaining shared allowances for the target region and billing account.
- A controlled production verification of the first customer and Arup notifications after approval.
