import assert from 'node:assert/strict'
import test from 'node:test'
import {
  makeV2EnquiriesHandler,
  makeV2EnquiryNotificationHandler,
  makeV2EnquiryNotificationRecoveryHandler,
} from '../../src/lib/v2/handlers.js'
import { ConflictError } from '../../src/lib/tableStore.js'
import { MemoryTableStore } from '../helpers/memoryTableStore.js'

const ORIGIN = 'https://quantumledgerline.com'
const IDEMPOTENCY_KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ENQUIRY_ID = '00000000-0000-4000-8000-000000000001'
const VALID_TOKEN = 't'.repeat(794)
const ENV = {
  BOOKING_V2_ENABLED_LEDGERLINE: 'true',
  BOOKING_ORIGINS_LEDGERLINE: ORIGIN,
  BOOKING_HASH_KEY: 'unit-test-hash-key',
  TURNSTILE_SECRET: 'unit-test-turnstile-secret',
  TURNSTILE_ACTION: 'book_demo',
  BOOKING_NOTIFY_SENDER: 'support@highvolt.tech',
}

function makeHarness({ turnstileSuccess = true, queueFailure = false, graphDelayMs = 0, graphStatus = 202, failStatusAfterMail = false, graphAuthFailures = 0 } = {}) {
  const store = new MemoryTableStore()
  const enquiries = new Map()
  const calls = { turnstile: [], queue: [], mail: [], inserts: 0, idempotencyLookups: 0 }
  const logs = []
  let statusFailure = failStatusAfterMail
  store.query = async ({ statements, stage, onTiming }) => {
    onTiming?.(stage, 2)
    const { sql, params } = statements[0]
    if (/SELECT TOP \(1\) \* FROM dbo\.enquiries WHERE idempotency_key/.test(sql)) {
      calls.idempotencyLookups++
      const row = [...enquiries.values()].find((entry) => entry.idempotency_key === params.key)
      return { rows: row ? [structuredClone(row)] : [] }
    }
    if (/SELECT TOP \(1\) \* FROM dbo\.enquiries WHERE enquiry_id/.test(sql)) {
      const row = enquiries.get(params.id)
      return { rows: row ? [structuredClone(row)] : [] }
    }
    if (/SELECT TOP \(@limit\) notification_type/i.test(sql)) {
      return { rows: [...enquiries.values()].filter((row) => row.email_status === 'pending' && row.email_attempts < 3).slice(0, params.limit).map((row) => ({ notification_type: 'enquiry', notification_id: row.enquiry_id })) }
    }
    if (/SELECT TOP \(@limit\) enquiry_id/i.test(sql)) {
      return { rows: [...enquiries.values()].filter((row) => row.email_status === 'pending' && row.email_attempts < 3).slice(0, params.limit).map((row) => ({ enquiry_id: row.enquiry_id, email_status: row.email_status })) }
    }
    if (/UPDATE dbo\.enquiries SET email_status = 'unknown'/.test(sql)) {
      const row = params.id ? enquiries.get(params.id) : null
      if (row) row.email_status = 'unknown'
      return { rowsAffected: [row ? 1 : 0] }
    }
    if (/INSERT INTO dbo\.enquiries/.test(sql)) {
      if ([...enquiries.values()].some((row) => row.idempotency_key === params.idempotencyKey)) throw new ConflictError()
      calls.inserts++
      const row = {
        enquiry_id: ENQUIRY_ID,
        site: params.site,
        source: params.source,
        full_name: params.fullName,
        work_email: params.workEmail,
        company: params.company,
        phone_number: params.phoneNumber,
        assigned_to: params.assignedTo,
        enquiry_status: 'new',
        email_status: 'pending',
        email_attempts: 0,
        idempotency_key: params.idempotencyKey,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      }
      enquiries.set(row.enquiry_id, row)
      return { rows: [structuredClone(row)], rowsAffected: [1] }
    }
    if (/UPDATE dbo\.enquiries SET email_status = 'sending'/.test(sql)) {
      const row = enquiries.get(params.id)
      if (!row || row.email_attempts >= 3 || !['pending', 'failed'].includes(row.email_status)) return { rows: [] }
      row.email_status = 'sending'
      row.email_attempts++
      return { rows: [structuredClone(row)], rowsAffected: [1] }
    }
    if (/UPDATE dbo\.enquiries SET email_status = @status/.test(sql)) {
      const row = enquiries.get(params.id)
      if (statusFailure && params.status === 'sent') {
        statusFailure = false
        throw new Error('mock_sql_status_failure')
      }
      if (row) row.email_status = params.status
      return { rows: [], rowsAffected: [row ? 1 : 0] }
    }
    throw new Error(`Unexpected enquiry SQL: ${sql}`)
  }

  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url)
    if (target === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      const form = new URLSearchParams(options.body)
      calls.turnstile.push({ token: form.get('response'), secret: form.get('secret') })
      return Response.json({ success: turnstileSuccess, hostname: 'quantumledgerline.com', action: 'book_demo' })
    }
    if (target === 'https://graph.microsoft.com/v1.0/users/support%40highvolt.tech/sendMail') {
      if (graphDelayMs) await new Promise((resolve) => setTimeout(resolve, graphDelayMs))
      calls.mail.push(JSON.parse(options.body))
      return new Response(null, { status: graphStatus })
    }
    throw new Error(`Unexpected external request: ${target}`)
  }

  const resources = {
    stores: { ledgerline: store },
    async getToken() {
      if (graphAuthFailures > 0) {
        graphAuthFailures--
        throw new Error('mock_graph_auth_failure')
      }
      return 'mock-graph-token'
    },
    async enqueueEnquiryNotification(id) {
      calls.queue.push(JSON.stringify({ enquiryId: id }))
      if (queueFailure) throw new Error('mock_queue_failure')
    },
  }
  const writeLog = (entry) => logs.push(entry)
  const context = { log: writeLog, warn: writeLog, error: writeLog }
  const env = () => ENV
  const handler = makeV2EnquiriesHandler(() => resources, env)
  const worker = makeV2EnquiryNotificationHandler(() => resources, env)
  const recovery = makeV2EnquiryNotificationRecoveryHandler(() => resources)
  const request = (overrides = {}) => new Request('https://function.example/api/v2/enquiries', {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      site: 'ledgerline',
      fullName: 'Ada Lovelace',
      workEmail: 'ada@example.test',
      company: 'Example Co',
      phoneNumber: '',
      idempotencyKey: IDEMPOTENCY_KEY,
      turnstileToken: VALID_TOKEN,
      clientTimings: { turnstileTokenMs: 35 },
      ...overrides,
    }),
  })

  return {
    calls, enquiries, logs, handler, worker, recovery, request, context,
    async processQueued(index = 0) { return worker(calls.queue[index], context) },
    restoreFetch() { globalThis.fetch = originalFetch },
  }
}

test('valid Turnstile submission is durably saved and queued without waiting for Graph email', async () => {
  const harness = makeHarness({ graphDelayMs: 350 })
  try {
    const response = await harness.handler(harness.request(), harness.context)
    assert.equal(response.status, 200)
    assert.deepEqual(response.jsonBody, { status: 'received' })
    assert.deepEqual(harness.calls.turnstile, [{ token: VALID_TOKEN, secret: ENV.TURNSTILE_SECRET }])
    assert.equal(harness.calls.inserts, 1)
    assert.deepEqual(harness.calls.queue, [`{"enquiryId":"${ENQUIRY_ID}"}`])
    assert.equal(harness.calls.idempotencyLookups, 0)
    assert.equal(harness.calls.mail.length, 0)
    assert.equal(harness.enquiries.get(ENQUIRY_ID).email_status, 'pending')
    const telemetry = harness.logs.join('\n')
    for (const stage of ['client_turnstile_token', 'turnstile_verify', 'sql_enquiry_insert', 'queue_publish', 'http_total']) assert.match(telemetry, new RegExp(`stage=${stage}`))
    assert.equal(telemetry.includes(VALID_TOKEN), false)
    assert.equal(telemetry.includes('ada@example.test'), false)

    await harness.processQueued()
    assert.equal(harness.calls.mail.length, 1)
    assert.equal(harness.calls.mail[0].message.toRecipients[0].emailAddress.address, 'arup@highvolt.tech')
    assert.equal(harness.enquiries.get(ENQUIRY_ID).email_status, 'sent')
  } finally {
    harness.restoreFetch()
  }
})

test('missing Turnstile token is rejected using the public API field name', async () => {
  const harness = makeHarness()
  try {
    const response = await harness.handler(harness.request({ turnstileToken: '' }), harness.context)
    assert.equal(response.status, 400)
    assert.deepEqual(response.jsonBody, { status: 'invalid', fields: ['turnstileToken'] })
    assert.equal(harness.calls.turnstile.length, 0)
    assert.equal(harness.calls.inserts, 0)
  } finally {
    harness.restoreFetch()
  }
})

test('Cloudflare rejection refuses an enquiry before SQL persistence or notification', async () => {
  const harness = makeHarness({ turnstileSuccess: false })
  try {
    const response = await harness.handler(harness.request(), harness.context)
    assert.equal(response.status, 403)
    assert.deepEqual(response.jsonBody, { status: 'verification_failed' })
    assert.deepEqual(harness.calls.turnstile, [{ token: VALID_TOKEN, secret: ENV.TURNSTILE_SECRET }])
    assert.equal(harness.calls.inserts, 0)
    assert.equal(harness.calls.mail.length, 0)
    assert.equal(harness.calls.queue.length, 0)
  } finally {
    harness.restoreFetch()
  }
})

test('duplicate enquiry retries do not duplicate SQL rows or send notifications twice', async () => {
  const harness = makeHarness()
  try {
    const first = await harness.handler(harness.request(), harness.context)
    const second = await harness.handler(harness.request(), harness.context)
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.deepEqual(second.jsonBody, { status: 'received' })
    assert.equal(harness.calls.inserts, 1)
    assert.equal(harness.calls.turnstile.length, 2)
    assert.equal(harness.calls.idempotencyLookups, 1)
    assert.equal(harness.calls.queue.length, 2)
    await harness.processQueued(0)
    await harness.processQueued(1)
    assert.equal(harness.calls.mail.length, 1)
    assert.equal(harness.enquiries.get(ENQUIRY_ID).email_status, 'sent')
  } finally {
    harness.restoreFetch()
  }
})

test('failed queue publication leaves the enquiry durable for recovery', async () => {
  const harness = makeHarness({ queueFailure: true })
  try {
    const response = await harness.handler(harness.request(), harness.context)
    assert.equal(response.status, 200)
    assert.equal(harness.enquiries.get(ENQUIRY_ID).email_status, 'pending')
    assert.equal(harness.calls.mail.length, 0)
    await harness.recovery(null, harness.context)
    assert.equal(harness.calls.queue.length, 2)
  } finally {
    harness.restoreFetch()
  }
})

test('calculator recovery disabled still queries and republishes ordinary enquiries without assessment SQL', async () => {
  let sql = ''; const queued=[]
  const resources={stores:{ledgerline:{async query(batch){sql=batch.statements[0].sql;return {rows:[{enquiry_id:ENQUIRY_ID,email_status:'pending'}]}}}},enqueueEnquiryNotification:async(message)=>queued.push(message)}
  const recovery=makeV2EnquiryNotificationRecoveryHandler(()=>resources,()=>({LEDGERLINE_CALCULATOR_PROCESSING_ENABLED:'false'}))
  await recovery(null,{log(){},warn(){},error(){}})
  assert.match(sql,/dbo\.enquiries/)
  assert.doesNotMatch(sql,/opportunity_assessments/)
  assert.deepEqual(queued,[ENQUIRY_ID])
})

test('uncertain Graph delivery is never automatically sent a second time', async () => {
  const harness = makeHarness({ graphStatus: 503 })
  try {
    await harness.handler(harness.request(), harness.context)
    await harness.processQueued()
    assert.equal(harness.enquiries.get(ENQUIRY_ID).email_status, 'unknown')
    assert.equal(harness.calls.mail.length, 1)
  } finally {
    harness.restoreFetch()
  }
})

test('accepted Graph mail with a failed SQL status update is recorded as uncertain', async () => {
  const harness = makeHarness({ failStatusAfterMail: true })
  try {
    await harness.handler(harness.request(), harness.context)
    await harness.processQueued()
    assert.equal(harness.enquiries.get(ENQUIRY_ID).email_status, 'unknown')
    assert.equal(harness.calls.mail.length, 1)
  } finally {
    harness.restoreFetch()
  }
})

test('notification worker retries transient auth failures and keeps the three-attempt SQL limit', async () => {
  const harness = makeHarness({ graphAuthFailures: 5 })
  try {
    await harness.handler(harness.request(), harness.context)
    for (let attempt = 0; attempt < 3; attempt++) {
      await assert.rejects(harness.processQueued(), /enquiry_notification_retryable/)
    }
    assert.equal(harness.enquiries.get(ENQUIRY_ID).email_attempts, 3)
    assert.equal(harness.enquiries.get(ENQUIRY_ID).email_status, 'failed')
    await harness.processQueued()
    assert.equal(harness.enquiries.get(ENQUIRY_ID).email_attempts, 3)
    assert.equal(harness.calls.mail.length, 0)
  } finally {
    harness.restoreFetch()
  }
})
