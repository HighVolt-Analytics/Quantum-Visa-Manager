import assert from 'node:assert/strict'
import test from 'node:test'
import { makeV2EnquiriesHandler } from '../../src/lib/v2/handlers.js'
import { MemoryTableStore } from '../helpers/memoryTableStore.js'

const ORIGIN = 'https://quantumledgerline.com'
const IDEMPOTENCY_KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const VALID_TOKEN = 't'.repeat(794)
const ENV = {
  BOOKING_V2_ENABLED_LEDGERLINE: 'true',
  BOOKING_ORIGINS_LEDGERLINE: ORIGIN,
  BOOKING_HASH_KEY: 'unit-test-hash-key',
  TURNSTILE_SECRET: 'unit-test-turnstile-secret',
  TURNSTILE_ACTION: 'book_demo',
}

function makeHarness({ turnstileSuccess = true } = {}) {
  const store = new MemoryTableStore()
  const enquiries = new Map()
  const calls = { turnstile: [], mail: [], inserts: 0 }
  store.query = async ({ statements }) => {
    const { sql, params } = statements[0]
    if (/SELECT TOP \(1\) \* FROM dbo\.enquiries WHERE idempotency_key/.test(sql)) {
      const row = [...enquiries.values()].find((entry) => entry.idempotency_key === params.key)
      return { rows: row ? [structuredClone(row)] : [] }
    }
    if (/INSERT INTO dbo\.enquiries/.test(sql)) {
      calls.inserts++
      const row = {
        enquiry_id: `enquiry-${calls.inserts}`,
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
      const row = [...enquiries.values()].find((entry) => entry.enquiry_id === params.id)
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
      return Response.json({
        success: turnstileSuccess,
        hostname: 'quantumledgerline.com',
        action: 'book_demo',
      })
    }
    if (target === 'https://graph.microsoft.com/v1.0/users/support%40highvolt.tech/sendMail') {
      calls.mail.push(JSON.parse(options.body))
      return new Response(null, { status: 202 })
    }
    throw new Error(`Unexpected external request: ${target}`)
  }

  const handler = makeV2EnquiriesHandler(
    () => ({ stores: { ledgerline: store }, getToken: async () => 'mock-graph-token' }),
    () => ENV,
  )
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
      ...overrides,
    }),
  })
  const context = { log: { log() {}, warn() {}, error() {} } }

  return {
    calls,
    enquiries,
    handler,
    request,
    context,
    restoreFetch() { globalThis.fetch = originalFetch },
  }
}

test('non-empty Turnstile token passes required-field validation and reaches verification', async () => {
  const harness = makeHarness()
  try {
    const response = await harness.handler(harness.request(), harness.context)
    assert.equal(response.status, 200)
    assert.deepEqual(response.jsonBody, { status: 'received' })
    assert.deepEqual(harness.calls.turnstile, [{ token: VALID_TOKEN, secret: ENV.TURNSTILE_SECRET }])
    assert.equal(harness.calls.inserts, 1)
    assert.equal(harness.calls.mail.length, 1)
    assert.equal(harness.calls.mail[0].message.toRecipients[0].emailAddress.address, 'arup@highvolt.tech')
    assert.equal(harness.enquiries.get('enquiry-1').email_status, 'sent')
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
  } finally {
    harness.restoreFetch()
  }
})

test('duplicate enquiry idempotency key does not persist or email twice', async () => {
  const harness = makeHarness()
  try {
    const first = await harness.handler(harness.request(), harness.context)
    const second = await harness.handler(harness.request(), harness.context)
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.deepEqual(second.jsonBody, { status: 'received' })
    assert.equal(harness.calls.inserts, 1)
    assert.equal(harness.calls.turnstile.length, 1)
    assert.equal(harness.calls.mail.length, 1)
  } finally {
    harness.restoreFetch()
  }
})
