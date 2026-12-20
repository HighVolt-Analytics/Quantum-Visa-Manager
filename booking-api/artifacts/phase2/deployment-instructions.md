# Deployment instructions (not executed)

This document is a release sequence only. Phase 2 did not change Azure resources, execute SQL, set app settings, merge branches, or send email.

1. Confirm the production price meters and region, Graph authorization and sender, public ingress/origin and Turnstile configuration, retention policy, and cost target.
2. Review the additive migration `sql/002_opportunity_assessments.sql` against the existing Ledgerline database backup/schema. Deploy that migration to the existing database first; do not create another database.
3. Deploy the backend PR. It reuses the existing Azure Function app, queue, recovery timer, Graph integration and storage. The migration must be present before the new recovery-timer SQL goes live.
4. Deploy the Enquiries portal PR and frontend PR with the portal API URL and public Turnstile site key in existing build/runtime configuration.
5. Keep `LEDGERLINE_CALCULATOR_ENABLED` unset or `false`; this is the default. Validate using mocks or separately approved non-production resources, including concurrent quota acceptance, independent customer/internal email outcomes, authorization, PDF regeneration and size limit, and actual marginal billing telemetry.
6. Enabling the flag and public production activation require a separate approval after those gates are reviewed. No such activation is part of Phase 2.

The feature flag must remain disabled through migration and code deployment. No production deployment or settings change was performed during this work.
