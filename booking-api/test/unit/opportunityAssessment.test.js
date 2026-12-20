import assert from 'node:assert/strict'
import test from 'node:test'
import { GraphError } from '../../src/lib/graph.js'
import { calculateOpportunity, validateCalculatorInputs } from '../../src/lib/v2/calculatorModel.js'
import { ASSESSMENT_PDF_SECTIONS, generateOpportunityAssessmentPdf, MAX_ASSESSMENT_PDF_BYTES } from '../../src/lib/v2/opportunityAssessmentPdf.js'
import { makeCalculatorAssessmentPdfHandler, makeOpportunityAssessmentSubmissionHandler, processOpportunityAssessmentMessage } from '../../src/lib/v2/opportunityAssessmentHandlers.js'
import { OpportunityAssessmentStore } from '../../src/lib/v2/opportunityAssessmentStore.js'

const input = (country = 'AU', invoices = 1000) => ({ country, currency: { AU: 'AUD', US: 'USD', SG: 'SGD', IN: 'INR' }[country], invoices, minutes: 10, cost: { AU: 4800, US: 6000, SG: 5500, IN: 30000 }[country], reduction: 80, delay: 6 })

test('assessment model validates country, currency, bounds and produces the frontend formula result', () => {
  const snapshot = calculateOpportunity(input())
  assert.equal(snapshot.modelVersion, 'ledgerline-opportunity-v1')
  assert.equal(snapshot.metrics.subscription, 750)
  assert.ok(Math.abs(snapshot.metrics.net - 3250) < 1e-9)
  assert.equal(snapshot.metrics.annual.net, snapshot.metrics.net * 12)
  assert.equal(snapshot.waiting.find((item) => item.months === 6).netValueForgone, snapshot.metrics.net * 6)
  assert.equal(snapshot.sensitivity.length, 9)
  assert.equal(validateCalculatorInputs({ ...input(), country: 'GB' }).ok, false)
  assert.equal(validateCalculatorInputs({ ...input(), currency: 'USD' }).fields.includes('currency'), true)
  assert.equal(validateCalculatorInputs({ ...input(), invoices: 20001 }).ok, false)
  assert.equal(validateCalculatorInputs({ ...input(), cost: -1 }).ok, false)
})

test('assessment model covers AU, US, SG and IN and negative net outcomes', () => {
  for (const country of ['AU', 'US', 'SG', 'IN']) {
    const snapshot = calculateOpportunity(input(country, 0))
    assert.equal(snapshot.inputs.currency, input(country).currency)
    assert.ok(snapshot.metrics.annual.net < 0)
    assert.equal(snapshot.waiting[0].netValueForgone, 0)
  }
})

test('branded PDF includes complete sections through 05 and remains under 1 MB', async () => {
  const snapshot = calculateOpportunity(input('SG'))
  const pdf = await generateOpportunityAssessmentPdf({
    customer: { fullName: 'Sample Customer', company: 'Example Company', workEmail: 'sample.customer@example.com' },
    snapshot,
    assessmentId: '11111111-1111-4111-8111-111111111111',
    now: new Date('2026-12-20T00:00:00Z'),
  })
  assert.ok(pdf.buffer.toString('latin1').startsWith('%PDF-'))
  assert.ok(pdf.bytes <= MAX_ASSESSMENT_PDF_BYTES)
  assert.ok(pdf.durationMs >= 0)
  assert.ok(pdf.rssDeltaBytes >= 0)
  assert.ok(pdf.pageCount >= 1 && pdf.pageCount <= 12)
  assert.deepEqual(pdf.sections, ASSESSMENT_PDF_SECTIONS)
})

test('worker generates one PDF, sends independently and preserves an ambiguous customer outcome', async () => {
  const snapshot = calculateOpportunity(input())
  const row = {
    assessment_id: '11111111-1111-4111-8111-111111111111', full_name: 'Sample Customer', company: 'Example Company',
    work_email: 'sample.customer@example.com', snapshot_json: JSON.stringify(snapshot), created_at: new Date().toISOString(),
    customer_email_status: 'pending', customer_email_attempts: 0, arup_email_status: 'pending', arup_email_attempts: 0,
  }
  const store = {
    async query({ statements }) {
      const sql = statements[0].sql
      if (sql.includes('SELECT TOP (1) *')) return { rows: [structuredClone(row)] }
      if (sql.includes("SET customer_email_status='sending'")) {
        if (!['pending', 'failed'].includes(row.customer_email_status)) return { rows: [] }
        row.customer_email_status = 'sending'; row.customer_email_attempts++
        return { rows: [structuredClone(row)] }
      }
      if (sql.includes("SET arup_email_status='sending'")) {
        if (!['pending', 'failed'].includes(row.arup_email_status)) return { rows: [] }
        row.arup_email_status = 'sending'; row.arup_email_attempts++
        return { rows: [structuredClone(row)] }
      }
      if (sql.includes('SET customer_email_status=@status')) row.customer_email_status = statements[0].params.status
      else if (sql.includes('SET arup_email_status=@status')) row.arup_email_status = statements[0].params.status
      return { rows: [] }
    },
  }
  const sent = []
  const logs = []
  const resources = { stores: { ledgerline: store }, mail: { async sendMail(message) {
    sent.push(message)
    if (message.to === 'sample.customer@example.com') throw new GraphError('timeout', { retryable: true, uncertain: true })
  } } }
  await processOpportunityAssessmentMessage({ type: 'opportunity_assessment', version: 1, assessmentId: row.assessment_id }, resources, { LEDGERLINE_CALCULATOR_PROCESSING_ENABLED: 'true' }, { info: (_name, record) => logs.push(record), warn: () => {} })
  assert.equal(sent.length, 2)
  assert.equal(sent[0].attachments[0].contentBytes, sent[1].attachments[0].contentBytes)
  assert.equal(row.customer_email_status, 'unknown')
  assert.equal(row.arup_email_status, 'sent')
  assert.equal(row.customer_email_attempts, 1)
  assert.equal(row.arup_email_attempts, 1)
  assert.equal(logs.filter((item) => item.stage === 'pdf_generation').length, 1)
})

test('public calculator feature is disabled by default before dependencies are used', async () => {
  const handler = makeOpportunityAssessmentSubmissionHandler(() => { throw new Error('resources should not be accessed') }, () => ({}))
  const response = await handler(new Request('https://function.test/api/v2/calculator/assessments', { method: 'POST', body: '{}' }), { log() {}, warn() {}, error() {} })
  assert.equal(response.status, 404)
  assert.equal(response.jsonBody.status, 'disabled')
})

test('PDF retrieval requires staff auth and applies per-user and global request limits', async () => {
  let calls = 0
  const env = () => ({ BOOKINGS_PORTAL_API_TOKEN: 'staff-token' })
  const getResources = () => ({ stores: { ledgerline: { async query() { calls++; return { rows: [] } } } } })
  const limited = makeCalculatorAssessmentPdfHandler(getResources, env, { serviceFactory: () => ({ rateLimited: async (_site, scope) => ({ limited: scope.endsWith('global'), retryAfterSeconds: 30 }) }) })
  const makeRequest = (headers = {}) => Object.assign(new Request('https://f.test/pdf', { headers }), { params: { assessmentId: '11111111-1111-4111-8111-111111111111' } })
  const noAuth = await limited(makeRequest())
  assert.equal(noAuth.status, 401)
  const repeated = await limited(makeRequest({ authorization: 'Bearer staff-token' }))
  assert.equal(repeated.status, 429)
  assert.equal(calls, 0)
})

test('SQL acceptance query serializes all instances and enforces global and recipient UTC-day ceilings', async () => {
  let statement
  const store = new OpportunityAssessmentStore({ async query(batch) { statement = batch.statements[0].sql; return { rows: [{ result: 'global_limit' }] } } })
  const result = await store.create({ assessmentId: '11111111-1111-4111-8111-111111111111', idempotencyKey: '22222222-2222-4222-8222-222222222222', fullName: 'A', company: 'B', workEmail: 'a@example.com', snapshot: calculateOpportunity(input()) })
  assert.equal(result.result, 'global_limit')
  assert.match(statement, /sp_getapplock/)
  assert.match(statement, /COUNT_BIG\(1\).*>= @globalDailyLimit/s)
  assert.match(statement, /recipient_hash=@recipientHash.*>= @recipientDailyLimit/s)
  assert.match(statement, /SYSUTCDATETIME/)
})

test('submission recalculates on the server and publishes a versioned message', async () => {
  let savedSnapshot
  const messages = []
  const store = { async query({ statements }) {
    const p = statements[0].params
    savedSnapshot = JSON.parse(p.snapshotJson)
    return { rows: [{ result: 'accepted', assessment_id: p.assessmentId }] }
  } }
  const handler = makeOpportunityAssessmentSubmissionHandler(
    () => ({ stores: { ledgerline: store }, enqueueEnquiryNotification: async (message) => messages.push(message) }),
    () => ({ LEDGERLINE_CALCULATOR_ENABLED: 'true', BOOKING_V2_ENABLED_LEDGERLINE: 'true', BOOKING_ORIGINS_LEDGERLINE: 'https://ledgerline.test' }),
    { serviceFactory: () => ({ rateLimited: async () => ({ limited: false }), verifyTurnstile: async () => ({ ok: true }) }) },
  )
  const request = new Request('https://function.test/api/v2/calculator/assessments', {
    method: 'POST', headers: { origin: 'https://ledgerline.test', 'content-type': 'application/json' },
    body: JSON.stringify({ fullName: 'Sample Customer', company: 'Example Company', workEmail: 'sample.customer@example.com', turnstileToken: 'mock-token', idempotencyKey: '22222222-2222-4222-8222-222222222222', inputs: input(), snapshot: { metrics: { annual: { net: 999999999 } } } }),
  })
  const response = await handler(request, { log() {}, warn() {}, error() {} })
  assert.equal(response.status, 202)
  assert.ok(Math.abs(savedSnapshot.metrics.annual.net - 39000) < 1e-8)
  assert.equal(messages.length, 1)
  assert.deepEqual(messages[0], { type: 'opportunity_assessment', version: 1, assessmentId: response.jsonBody.assessmentId })
})
