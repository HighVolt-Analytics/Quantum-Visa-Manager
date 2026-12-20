import { app } from '@azure/functions'
import { makeAvailabilityHandler } from './functions/availability.js'
import { makeBookingsHandler } from './functions/bookings.js'
import { makeDiagnosticsHandler } from './functions/diagnostics.js'
import { makeReconcileHandler } from './functions/reconcile.js'
import { makeV2AvailabilityHandler, makeV2BookingsHandler, makeV2EnquiriesHandler, makeV2EnquiryNotificationHandler, makeV2EnquiryNotificationRecoveryHandler, makeV2LegacyNoteHandler, makeV2MeetingLookupHandler, makeV2MicrosoftBookingsHandler, makeV2ReconcileHandler, makeV2StaffDetailHandler, makeV2StaffEnquiriesHandler, makeV2StaffEnquiryRetryHandler, makeV2StaffHandler, serviceFrom } from './lib/v2/handlers.js'
import { makeCalculatorAssessmentListHandler, makeCalculatorAssessmentPdfHandler, makeCalculatorAssessmentStatusHandler, makeOpportunityAssessmentSubmissionHandler } from './lib/v2/opportunityAssessmentHandlers.js'
import { getDiagnosticsDeps, getRuntime, getSharedResources } from './runtime.js'
import { LEDGERLINE_ENQUIRY_QUEUE } from './lib/v2/enquiryQueue.js'

const runtime = () => getRuntime()

app.http('availability', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'availability',
  handler: makeAvailabilityHandler(runtime),
})

app.http('bookings', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'bookings',
  handler: makeBookingsHandler(runtime),
})

// Admin key required, and returns 404 unless BOOKING_DIAGNOSTICS_ENABLED=true.
app.http('diagnostics', {
  methods: ['POST'],
  authLevel: 'admin',
  route: 'diagnostics',
  handler: makeDiagnosticsHandler(() => getDiagnosticsDeps()),
})

app.timer('reconcile', {
  schedule: '0 */5 * * * *',
  runOnStartup: false,
  handler: makeReconcileHandler(runtime),
})

const resources = () => getSharedResources()

app.http('v2Availability', {
  methods: ['GET', 'OPTIONS'],
  authLevel: 'anonymous',
  route: 'v2/availability',
  handler: makeV2AvailabilityHandler(resources),
})

app.http('v2Bookings', {
  methods: ['POST', 'OPTIONS'],
  authLevel: 'anonymous',
  route: 'v2/bookings',
  handler: makeV2BookingsHandler(resources),
})

app.http('v2Enquiries', {
  methods: ['POST', 'OPTIONS'],
  authLevel: 'anonymous',
  route: 'v2/enquiries',
  handler: makeV2EnquiriesHandler(resources),
})

app.storageQueue('v2EnquiryNotification', {
  queueName: LEDGERLINE_ENQUIRY_QUEUE,
  connection: 'AzureWebJobsStorage',
  handler: makeV2EnquiryNotificationHandler(resources),
})

app.timer('v2EnquiryNotificationRecovery', {
  schedule: '0 */5 * * * *',
  runOnStartup: false,
  handler: makeV2EnquiryNotificationRecoveryHandler(resources, () => process.env),
})

app.http('v2OpportunityAssessment', {
  methods: ['POST', 'OPTIONS'],
  authLevel: 'anonymous',
  route: 'v2/calculator/assessments',
  handler: makeOpportunityAssessmentSubmissionHandler(resources, () => process.env, { serviceFactory: (r, e, log) => serviceFrom(r, e, log).service }),
})

app.http('v2StaffCalculatorAssessments', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'v2/staff/calculator-assessments',
  handler: makeCalculatorAssessmentListHandler(resources),
})

app.http('v2StaffCalculatorAssessmentStatus', {
  methods: ['PATCH'],
  authLevel: 'anonymous',
  route: 'v2/staff/calculator-assessments/{assessmentId}',
  handler: makeCalculatorAssessmentStatusHandler(resources),
})

app.http('v2StaffCalculatorAssessmentPdf', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'v2/staff/calculator-assessments/{assessmentId}/pdf',
  handler: makeCalculatorAssessmentPdfHandler(resources, () => process.env, { serviceFactory: (r, e, log) => serviceFrom(r, e, log).service }),
})

app.http('v2StaffEnquiries', {
  methods: ['GET', 'PATCH'],
  authLevel: 'anonymous',
  route: 'v2/staff/enquiries',
  handler: makeV2StaffEnquiriesHandler(resources),
})

app.http('v2StaffEnquiryRetry', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'v2/staff/enquiries/{enquiryId}/retry-email',
  handler: makeV2StaffEnquiryRetryHandler(resources),
})

app.http('v2StaffBookings', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'v2/staff/bookings',
  handler: makeV2StaffHandler(resources),
})

app.http('v2StaffBooking', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'v2/staff/bookings/{site}/{bookingId}',
  handler: makeV2StaffDetailHandler(resources),
})

app.timer('v2Reconcile', {
  schedule: '0 */5 * * * *',
  runOnStartup: false,
  handler: makeV2ReconcileHandler(resources),
})

app.http('v2MicrosoftBookings', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'v2/staff/microsoft-bookings',
  handler: makeV2MicrosoftBookingsHandler(resources),
})

app.http('v2MeetingLookup', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'v2/staff/meeting-lookup/{bookingId}',
  handler: makeV2MeetingLookupHandler(resources),
})

app.http('v2LegacyNote', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'v2/staff/legacy-notes/{bookingId}',
  handler: makeV2LegacyNoteHandler(resources),
})
