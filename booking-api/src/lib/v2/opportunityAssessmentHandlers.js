import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { GraphError } from '../graph.js'
import { clientIp, corsPreflight, json } from '../http.js'
import { createLogger, errorCode } from '../log.js'
import { TURNSTILE_ERROR_CODES } from '../turnstile.js'
import { publicWriteGate, readV2Config, siteTurnstileHostnames } from './config.js'
import { calculateOpportunity, validateCalculatorInputs } from './calculatorModel.js'
import { ASSESSMENT_PDF_TEMPLATE_VERSION, generateOpportunityAssessmentPdf } from './opportunityAssessmentPdf.js'
import { OpportunityAssessmentStore } from './opportunityAssessmentStore.js'

const INTERNAL_RECIPIENT = 'arup@highvolt.tech'
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
let activePdfGenerations = 0
const MAX_ACTIVE_PDF_GENERATIONS = 2
async function readBoundedBody(request, maxBytes) {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks = []; let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) { await reader.cancel(); throw new Error('request_body_too_large') }
      chunks.push(Buffer.from(value))
    }
  } finally { reader.releaseLock() }
  return Buffer.concat(chunks, size).toString('utf8')
}
// eslint-disable-next-line no-control-regex
const clean = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : ''
export function boundedCalculatorLimit(value, fallback, max) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= max ? parsed : fallback
}
function staffUnauthorized(request, cfg) {
  if (!cfg.staffToken) return json(503, { status: 'unconfigured' })
  const header = request.headers.get('authorization') || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  const a = Buffer.from(token)
  const b = Buffer.from(cfg.staffToken)
  return a.length === b.length && timingSafeEqual(a, b) ? null : json(401, { status: 'unauthorized' })
}

export function makeOpportunityAssessmentSubmissionHandler(getResources, env = () => process.env, { serviceFactory } = {}) {
  return async (request, context) => {
    const log = createLogger(context)
    const started = performance.now()
    const origin = request.headers.get('origin') || ''
    const current = env()
    const cfg = readV2Config(current)
    const allowed = cfg.sites.ledgerline.origins
    const respond = (status, body) => json(status, body, origin && allowed.includes(origin) ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' } : {})
    if (request.method === 'OPTIONS') return corsPreflight(origin, allowed)
    try {
      if (current.LEDGERLINE_CALCULATOR_ENABLED !== 'true') return respond(404, { status: 'disabled' })
      if (!origin || !allowed.includes(origin)) return respond(403, { status: 'forbidden' })
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) return respond(415, { status: 'unsupported_media_type' })
      if (Number(request.headers.get('content-length') || 0) > 12288) return respond(413, { status: 'invalid', fields: ['body'] })
      let raw
      try { raw = await readBoundedBody(request, 12288) } catch { return respond(413, { status: 'invalid', fields: ['body'] }) }
      let body
      try { body = JSON.parse(raw) } catch { return respond(400, { status: 'invalid', fields: ['body'] }) }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return respond(400, { status: 'invalid', fields: ['body'] })
      const gate = publicWriteGate(cfg, 'ledgerline', origin)
      if (!gate.ok) return respond(gate.httpStatus, gate.body)
      const fullName = clean(body.fullName, 160)
      const company = clean(body.company, 180)
      const workEmail = clean(body.workEmail, 254).toLowerCase()
      const token = clean(body.turnstileToken, 2048)
      const idempotencyKey = typeof body.idempotencyKey === 'string' && UUID_RE.test(body.idempotencyKey) ? body.idempotencyKey.toLowerCase() : ''
      const fields = []
      if (!fullName) fields.push('fullName')
      if (!company) fields.push('company')
      if (!workEmail || !EMAIL_RE.test(workEmail)) fields.push('workEmail')
      if (!token) fields.push('turnstileToken')
      if (!idempotencyKey) fields.push('idempotencyKey')
      const checked = validateCalculatorInputs(body.inputs)
      fields.push(...checked.fields.map((field) => `inputs.${field}`))
      if (fields.length) return respond(400, { status: 'invalid', fields: [...new Set(fields)] })

      const resources = getResources()
      const store = resources.stores?.ledgerline
      if (!store) return respond(503, { status: 'unavailable' })
      const ip = clientIp(request)
      const service = serviceFactory ? serviceFactory(resources, current, log) : null
      if (service) {
        const rate = await service.rateLimited('ledgerline', 'opportunity-calculator', ip || 'unknown')
        if (rate.limited) return respond(429, { status: 'rate_limited', retryAfterSeconds: rate.retryAfterSeconds })
        // This UUID identifies one Siteverify operation. The calculator's request
        // idempotency key is for SQL acceptance, and a retried request may carry a
        // fresh Turnstile token that must not reuse Siteverify's prior result.
        const verificationIdempotencyKey = randomUUID()
        const verified = await service.verifyTurnstile({ token, remoteIp: ip, idempotencyKey: verificationIdempotencyKey, expectedHostnames: siteTurnstileHostnames(allowed), calculator: true })
        if (!verified.ok) {
          const allowedReasons = new Set(['missing', 'rejected', 'hostname', 'action', 'unavailable'])
          const reason = allowedReasons.has(verified.reason) ? verified.reason : 'unknown'
          const codes = Array.isArray(verified.diagnostics?.errorCodes)
            ? verified.diagnostics.errorCodes.filter((code) => typeof code === 'string' && TURNSTILE_ERROR_CODES.has(code)).join(',')
            : ''
          log.warn('v2_calculator_turnstile_failed', {
            reason,
            cloudflareErrorCodes: codes || 'none',
            hostnameMatched: verified.diagnostics?.hostnameMatched,
            actionMatched: verified.diagnostics?.actionMatched,
            expectedAction: verified.diagnostics?.expectedAction,
            receivedAction: verified.diagnostics?.receivedAction,
            tokenLength: token.length,
          })
          return respond(reason === 'unavailable' ? 503 : 403, { status: reason === 'unavailable' ? 'verification_unavailable' : 'verification_failed' })
        }
      } else {
        return respond(503, { status: 'verification_unavailable' })
      }
      const snapshot = { ...calculateOpportunity(body.inputs), reportTemplateVersion: ASSESSMENT_PDF_TEMPLATE_VERSION }
      const repo = new OpportunityAssessmentStore(store, { log })
      const created = await repo.create({ assessmentId: randomUUID(), idempotencyKey, fullName, company, workEmail, snapshot,
        globalDailyLimit: boundedCalculatorLimit(current.LEDGERLINE_CALCULATOR_GLOBAL_DAILY_LIMIT, 20, 100),
        recipientDailyLimit: boundedCalculatorLimit(current.LEDGERLINE_CALCULATOR_RECIPIENT_DAILY_LIMIT, 3, 10) })
      if (created.result === 'duplicate') {
        let prior
        try { prior = JSON.parse(created.row.snapshot_json) } catch { return respond(503, { status: 'unavailable' }) }
        const same = created.row.full_name === fullName && created.row.company === company && created.row.work_email === workEmail && JSON.stringify(prior.inputs) === JSON.stringify(snapshot.inputs)
        if (!same) return respond(409, { status: 'idempotency_conflict' })
      }
      if (created.result === 'global_limit') return respond(429, { status: 'daily_limit' })
      if (created.result === 'recipient_limit') return respond(429, { status: 'recipient_limit' })
      if (created.result === 'unavailable') return respond(503, { status: 'unavailable' })
      if (created.result === 'accepted') {
        try {
          if (typeof resources.enqueueEnquiryNotification !== 'function') throw new Error('queue_unavailable')
          await resources.enqueueEnquiryNotification({ type: 'opportunity_assessment', version: 1, assessmentId: created.row.assessment_id })
        }
        catch (err) { log.warn('v2_assessment_queue_publish_failed', { code: errorCode(err) }) }
      }
      return respond(202, { status: 'accepted', assessmentId: created.row.assessment_id, duplicate: created.result === 'duplicate' })
    } catch (err) {
      log.error('v2_assessment_submission_failed', { code: errorCode(err) })
      return respond(500, { status: 'error' })
    } finally {
      log.info('v2_opportunity_assessment_stage', { stage: 'http_total', durationMs: Math.round(performance.now() - started) })
    }
  }
}

function customerText(row, snapshot) {
  const m = snapshot.metrics
  const i = snapshot.inputs
  const money = (value) => new Intl.NumberFormat(i.country === 'AU' ? 'en-AU' : i.country === 'US' ? 'en-US' : i.country === 'SG' ? 'en-SG' : 'en-IN', { style: 'currency', currency: i.currency, maximumFractionDigits: 0 }).format(value)
  return `Hello ${row.full_name},\n\nThank you for requesting a Quantum LedgerLine proof of concept. Your personalized assessment is attached.\n\nIllustrative highlights\nAnnual net productivity opportunity: ${money(m.annual.net)}\nMonthly net opportunity: ${money(m.net)}\nPotential return on subscription: ${m.roi.toFixed(1)}%\nPotential employee capacity returned: ${m.annual.hours.toFixed(1)} hours/year\n\nWe can validate the assumptions in a complimentary 14-day proof of concept within an agreed scope. Estimates require validation with your actual workflow; productivity value is not guaranteed cash savings and implementation costs are excluded.\n\nRegards,\nQuantum LedgerLine\nsales@highvolt.tech · quantumledgerline.com`
}

function arupText(row, snapshot) {
  const i = snapshot.inputs
  const m = snapshot.metrics
  return [
    'New Quantum LedgerLine Opportunity Calculator proof of concept request', '',
    `Reference: ${row.assessment_id}`, `Name: ${row.full_name}`, `Company: ${row.company}`, `Work email: ${row.work_email}`,
    `Country: ${i.countryName} (${i.currency})`, `Monthly invoices: ${i.invoices}`, `Minutes per invoice: ${i.minutes}`,
    `Monthly employee cost: ${i.cost} ${i.currency}`, `Time reduction: ${i.reduction}%`, `Delay period: ${i.delay} months`,
    `Annual net opportunity: ${m.annual.net.toFixed(2)} ${i.currency}`, `Monthly net opportunity: ${m.net.toFixed(2)} ${i.currency}`,
    `Potential ROI: ${m.roi.toFixed(1)}%`, `Employee hours returned/year: ${m.annual.hours.toFixed(1)}`,
    `Submitted (UTC): ${row.created_at || new Date().toISOString()}`,
  ].join('\n')
}

async function sendClaimedRecipient({ claimed, recipient, repo, resources, sender, log, pdfBuffer }) {
  const key = recipient === 'customer' ? 'customer' : 'arup'
  const to = key === 'customer' ? claimed.work_email : INTERNAL_RECIPIENT
  const snapshot = JSON.parse(claimed.snapshot_json)
  const subject = key === 'customer' ? 'Your Personalized Quantum LedgerLine Opportunity Assessment' : `New Quantum LedgerLine Proof of Concept Request – ${claimed.company}`
  const body = key === 'customer' ? customerText(claimed, snapshot) : arupText(claimed, snapshot)
  try {
    await resources.mail.sendMail({ sender, to, subject, body, idempotencyKey: `opportunity-${claimed.assessment_id}-${key}`, attachments: [{ name: `LedgerLine-Opportunity-Assessment-${claimed.assessment_id}.pdf`, contentType: 'application/pdf', contentBytes: pdfBuffer.toString('base64') }] })
  } catch (err) {
    const unknown = err instanceof GraphError && err.uncertain
    const retryable = !unknown && (!(err instanceof GraphError) || err.retryable)
    const outcome = unknown ? 'unknown' : 'failed'
    await repo.setOutcome(claimed.assessment_id, key, outcome, retryable).catch(() => {})
    log.warn('v2_opportunity_assessment_email_failed', { recipient: key, outcome, retryable, code: errorCode(err) })
    return
  }
  try {
    await repo.setOutcome(claimed.assessment_id, key, 'sent', false)
    log.info('v2_opportunity_assessment_stage', { stage: `${key}_email`, outcome: 'accepted_by_graph' })
  } catch (err) {
    // Graph accepted the send, but SQL did not confirm the status. Never auto-send it again.
    await repo.setOutcome(claimed.assessment_id, key, 'unknown', false).catch(() => {})
    log.warn('v2_opportunity_assessment_status_unknown', { recipient: key, code: errorCode(err) })
  }
}

export async function processOpportunityAssessmentMessage(message, resources, env, log) {
  if (message?.type !== 'opportunity_assessment' || message?.version !== 1 || !UUID_RE.test(message.assessmentId || '')) throw new Error('invalid_assessment_message')
  if (env?.LEDGERLINE_CALCULATOR_PROCESSING_ENABLED !== 'true' || env?.LEDGERLINE_CALCULATOR_EMERGENCY_STOP === 'true') throw new Error('calculator_processing_disabled')
  const row = await new OpportunityAssessmentStore(resources.stores?.ledgerline, { log }).byId(message.assessmentId)
  if (!row) return
  const repo = new OpportunityAssessmentStore(resources.stores.ledgerline, { log })
  let pdf
  try {
    pdf = await generateOpportunityAssessmentPdf({ customer: row, snapshot: JSON.parse(row.snapshot_json), assessmentId: row.assessment_id, now: new Date(row.created_at) })
    log.info('v2_opportunity_assessment_stage', { stage: 'pdf_generation', durationMs: Math.round(pdf.durationMs), bytes: pdf.bytes, rssDeltaBytes: pdf.rssDeltaBytes })
  } catch (err) {
    log.warn('v2_opportunity_assessment_pdf_failed', { code: errorCode(err) })
    throw new Error('assessment_pdf_generation_failed')
  }
  const sender = readV2Config(env).notifySender
  const customerClaim = await repo.claim(row.assessment_id, 'customer')
  if (customerClaim) await sendClaimedRecipient({ claimed: customerClaim, recipient: 'customer', repo, resources, sender, log, pdfBuffer: pdf.buffer })
  // Claim Arup only immediately before its Graph request so an interruption cannot strand it in sending.
  const arupClaim = await repo.claim(row.assessment_id, 'arup')
  if (arupClaim) await sendClaimedRecipient({ claimed: arupClaim, recipient: 'arup', repo, resources, sender, log, pdfBuffer: pdf.buffer })
}

export function makeCalculatorAssessmentListHandler(getResources, env = () => process.env) {
  return async (request) => {
    const cfg = readV2Config(env())
    const denied = staffUnauthorized(request, cfg)
    if (denied) return denied
    try {
      const url = new URL(request.url)
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 20))
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0)
      const result = await new OpportunityAssessmentStore(getResources().stores?.ledgerline).list({
        status: url.searchParams.get('status') || '', from: url.searchParams.get('from') || '', to: url.searchParams.get('to') || '',
        search: (url.searchParams.get('search') || '').slice(0, 120), limit, offset,
      })
      return json(200, { status: 'ok', ...result, total: Number(result.summary.total || 0) })
    } catch { return json(500, { status: 'error' }) }
  }
}

export function makeCalculatorAssessmentPdfHandler(getResources, env = () => process.env, { pdfGenerator = generateOpportunityAssessmentPdf, serviceFactory } = {}) {
  return async (request) => {
    const cfg = readV2Config(env())
    const denied = staffUnauthorized(request, cfg)
    if (denied) return denied
    const id = request.params?.assessmentId || ''
    if (!UUID_RE.test(id)) return json(400, { status: 'invalid' })
    const identity = request.headers.get('x-staff-identity') || ''
    const identityTimestamp = request.headers.get('x-staff-identity-time') || ''
    const identitySignature = request.headers.get('x-staff-identity-signature') || ''
    const secret = cfg.staffToken
    const expectedSignature = createHmac('sha256', secret).update(`pdf\n${identity}\n${identityTimestamp}`).digest('hex')
    const receivedSignature = Buffer.from(identitySignature)
    const expected = Buffer.from(expectedSignature)
    const timestamp = Number(identityTimestamp)
    if (!identity || !Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > 300_000 || receivedSignature.length !== expected.length || !timingSafeEqual(receivedSignature, expected)) return json(401, { status: 'unauthorized' })
    const resources = getResources()
    const service = serviceFactory?.(resources, env(), createLogger())
    if (service) {
      const user = await service.rateLimited('ledgerline', 'calculator-pdf-user', identity)
      const global = await service.rateLimited('ledgerline', 'calculator-pdf-global', 'global')
      if (user.limited || global.limited) return json(429, { status: 'rate_limited' }, { 'Retry-After': String(Math.max(user.retryAfterSeconds || 0, global.retryAfterSeconds || 0)) })
    }
    if (activePdfGenerations >= MAX_ACTIVE_PDF_GENERATIONS) return json(429, { status: 'busy' })
    activePdfGenerations++
    try {
      const row = await new OpportunityAssessmentStore(resources.stores?.ledgerline).byId(id)
      if (!row) return json(404, { status: 'not_found' })
      const repo = new OpportunityAssessmentStore(resources.stores?.ledgerline)
      const holder = randomUUID()
      if (!await repo.acquirePdfGenerationSlot(holder)) return json(429, { status: 'generation_busy' }, { 'Retry-After': '5' })
      try {
        const generated = await pdfGenerator({ customer: row, snapshot: JSON.parse(row.snapshot_json), assessmentId: row.assessment_id, now: new Date(row.created_at) })
        return new Response(generated.buffer, { status: 200, headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="LedgerLine-Assessment-${row.assessment_id}.pdf"`, 'Content-Length': String(generated.bytes), 'Cache-Control': 'private, no-store' } })
      } finally { await repo.releasePdfGenerationSlot(holder).catch(() => {}) }
    } catch { return json(500, { status: 'error' }) }
    finally { activePdfGenerations-- }
  }
}

export function makeCalculatorAssessmentStatusHandler(getResources, env = () => process.env) {
  return async (request) => {
    const cfg = readV2Config(env())
    const denied = staffUnauthorized(request, cfg)
    if (denied) return denied
    const body = await request.json().catch(() => null)
    if (!UUID_RE.test(body?.assessmentId || '') || !['new', 'contacted', 'closed'].includes(body?.enquiryStatus)) return json(400, { status: 'invalid' })
    const result = await new OpportunityAssessmentStore(getResources().stores?.ledgerline).setStatus(body.assessmentId, body.enquiryStatus)
    return result.rows?.[0] ? json(200, { status: 'ok' }) : json(404, { status: 'not_found' })
  }
}

export function calculatorPreflight(request, cfg) { return corsPreflight(request.headers.get('origin') || '', cfg.sites.ledgerline.origins) }
