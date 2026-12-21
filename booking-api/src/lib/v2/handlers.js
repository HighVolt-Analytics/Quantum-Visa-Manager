import { GraphError } from '../graph.js'
import { clientIp, corsPreflight, json, originAllowed, withAllowedOriginCors } from '../http.js'
import { createLogger, errorCode } from '../log.js'
import { NOTE_PROPERTY_ID, readConfig } from '../config.js'
import { TURNSTILE_ACTION_NAMES, verifyTurnstile } from '../turnstile.js'
import { publicWriteGate, readV2Config } from './config.js'
import { deriveMarket } from './market.js'
import { readMicrosoftBookings } from './microsoftBookings.js'
import { SITES, SITE_DOMAINS } from './roster.js'
import { isValidTimeZone } from './schedule.js'
import { V2BookingService } from './service.js'
import { timingSafeEqual } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { EnquiriesStore } from './enquiriesStore.js'
import { ConflictError } from '../tableStore.js'
import { siteTurnstileHostnames } from './config.js'
import { processOpportunityAssessmentMessage } from './opportunityAssessmentHandlers.js'

function tokensMatch(provided, expected) {
  if (!expected || !provided) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function staffUnauthorized(request, cfg) {
  if (!cfg.staffToken) return json(503, { status: 'unconfigured', missing: ['BOOKINGS_PORTAL_API_TOKEN'] })
  const header = request.headers.get('authorization') || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!tokensMatch(token, cfg.staffToken)) return json(401, { status: 'unauthorized' })
  return null
}

export function graphClient(getToken, fetchImpl = fetch, onTiming) {
  const GRAPH = 'https://graph.microsoft.com/v1.0'
  async function request(mailbox, method, path, body) {
    if (!mailbox) throw new GraphError('mailbox_unconfigured', { status: 503 })
    let started = performance.now()
    let token
    try {
      token = await getToken()
    } finally {
      onTiming?.('graph_auth', Math.round(performance.now() - started))
    }
    let res
    started = performance.now()
    try {
      res = await fetchImpl(`${GRAPH}/users/${encodeURIComponent(mailbox)}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Prefer: 'outlook.timezone="UTC", IdType="ImmutableId"',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      })
    } catch (err) {
      const code = err?.name === 'TimeoutError' ? 'timeout' : 'network'
      throw new GraphError(code, { retryable: true, uncertain: method !== 'GET' })
    } finally {
      onTiming?.('graph_request', Math.round(performance.now() - started))
    }
    if (res.status === 204) return null
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      const retryable = res.status >= 500
      throw new GraphError(data?.error?.code || `http_${res.status}`, {
        status: res.status,
        retryable,
        // Preserve the existing shared-client behavior for booking and enquiry workflows.
        uncertain: res.status >= 500 && method !== 'GET',
      })
    }
    return data
  }
  return {
    async getSchedule(mailbox, startIso, endIso) {
      const data = await request(mailbox, 'POST', '/calendar/getSchedule', {
        schedules: [mailbox],
        startTime: { dateTime: startIso.replace('Z', ''), timeZone: 'UTC' },
        endTime: { dateTime: endIso.replace('Z', ''), timeZone: 'UTC' },
        availabilityViewInterval: 30,
      })
      const item = data?.value?.[0]
      const view = item?.availabilityView
      if (!item || item.error || typeof view !== 'string' || !view.length) {
        throw new GraphError('schedule_unavailable', { status: 502 })
      }
      return view
    },
    async findByBooking(mailbox, bookingId) {
      const filter = `singleValueExtendedProperties/Any(ep: ep/id eq 'String {6c1a9e40-2b7d-4f5a-8c31-9d0e4a7b2c18} Name HvBookingV2Id' and ep/value eq '${bookingId}')`
      const data = await request(mailbox, 'GET', `/events?$filter=${encodeURIComponent(filter)}&$select=id,isCancelled&$top=5`)
      return data?.value || []
    },
    async createEvent(mailbox, payload) {
      return request(mailbox, 'POST', '/events', {
        subject: payload.subject,
        body: { contentType: 'text', content: 'Join with the Microsoft Teams link in this invitation.' },
        start: { dateTime: payload.start.replace('Z', ''), timeZone: 'UTC' },
        end: { dateTime: payload.end.replace('Z', ''), timeZone: 'UTC' },
        attendees: payload.attendees.map((person) => ({
          emailAddress: { address: person.email, name: person.name },
          type: 'required',
        })),
        isOnlineMeeting: true,
        onlineMeetingProvider: 'teamsForBusiness',
        transactionId: payload.transactionId,
        singleValueExtendedProperties: [{ id: payload.propertyId, value: payload.bookingId }],
      })
    },
    async sendMail({ sender, to, subject, body, bodyContentType = 'text', idempotencyKey, attachments = [] }) {
      await request(sender, 'POST', '/sendMail', {
        message: {
          subject,
          body: { contentType: bodyContentType, content: body },
          toRecipients: [{ emailAddress: { address: to } }],
          internetMessageHeaders: [{ name: 'x-hv-booking-mail', value: idempotencyKey }],
          ...(attachments.length ? { attachments: attachments.map((item) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: item.name, contentType: item.contentType, contentBytes: item.contentBytes })) } : {}),
        },
        saveToSentItems: true,
      })
      return { acceptedByGraph: true }
    },
  }
}

const ENQUIRY_EMAIL = 'arup@highvolt.tech'
const ENQUIRY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
let enquiryInvocationCount = 0
// eslint-disable-next-line no-control-regex
const cleanText = (value, max) => typeof value === 'string' && value.trim() && value.trim().length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : ''

async function sendEnquiryNotice(row, resources, cfg, log) {
  if (!resources.getToken) return { status: 'pending', retryable: false }
  const repo = new EnquiriesStore(resources.stores.ledgerline, { log })
  const mail = graphClient(resources.getToken, fetch, (stage, durationMs) =>
    log?.info('v2_enquiry_stage', { site: 'ledgerline', stage, durationMs }))
  const claimed = await repo.claimEmail(row.enquiry_id)
  const current = claimed.rows?.[0]
  if (!current) return { status: 'not_claimed', retryable: false }
  const body = [
    'A new Quantum LedgerLine website enquiry was received.', '',
    `Enquiry ID: ${current.enquiry_id}`,
    `Name: ${current.full_name}`,
    `Work email: ${current.work_email}`,
    `Company: ${current.company}`,
    `Phone: ${current.phone_number || 'Not provided'}`,
    `Received: ${current.created_at || ''}`,
    `Source: ${current.source}`,
  ].join('\n')
  try {
    await mail.sendMail({ sender: cfg.notifySender, to: ENQUIRY_EMAIL, subject: 'New website enquiry – Quantum LedgerLine', body, idempotencyKey: `enquiry-${current.enquiry_id}` })
  } catch (err) {
    const state = err instanceof GraphError && err.uncertain ? 'unknown' : 'failed'
    await repo.setEmail(current.enquiry_id, state).catch(() => {})
    return { status: state, retryable: state === 'failed' && (!(err instanceof GraphError) || err.retryable) }
  }
  try {
    await repo.setEmail(current.enquiry_id, 'sent')
    return { status: 'sent', retryable: false }
  } catch (err) {
    // Graph accepted the notification but SQL did not record it. Treat the result
    // as uncertain and never send a duplicate automatically.
    log?.warn('v2_enquiry_status_update_failed', { site: 'ledgerline', code: errorCode(err) })
    await repo.setEmail(current.enquiry_id, 'unknown').catch(() => {})
    return { status: 'unknown', retryable: false }
  }
}

/** Public Ledgerline popup intake; uses only the existing SQL table and existing Graph sender. */
export function makeV2EnquiriesHandler(getResources, env = () => process.env) {
  return async (request, context) => {
    const log = createLogger(context)
    const requestStarted = performance.now()
    log.info('v2_enquiry_stage', {
      site: 'ledgerline',
      stage: 'function_process_age',
      durationMs: Math.round(process.uptime() * 1000),
      status: enquiryInvocationCount++ === 0 ? 'first' : 'warm',
    })
    const origin = request.headers.get('origin') || ''
    const current = env()
    const cfg = readV2Config(current)
    const allowed = siteOrigins(cfg, 'ledgerline')
    const respond = (status, body) => v2PublicReply(json(status, body), origin, allowed)
    if (request.method === 'OPTIONS') return corsPreflight(origin, allowed)
    try {
      if (Number(request.headers.get('content-length') || 0) > 8192) return respond(413, { status: 'invalid', fields: ['body'] })
      const rawBody = await request.text()
      if (rawBody.length > 8192) return respond(413, { status: 'invalid', fields: ['body'] })
      const body = (() => { try { return JSON.parse(rawBody) } catch { return null } })()
      if (!body || typeof body !== 'object' || body.site !== 'ledgerline') return respond(400, { status: 'invalid', fields: ['body'] })
      const clientTurnstileMs = body.clientTimings?.turnstileTokenMs
      if (typeof clientTurnstileMs === 'number' && Number.isFinite(clientTurnstileMs) && clientTurnstileMs >= 0 && clientTurnstileMs <= 600000) {
        log.info('v2_enquiry_stage', { site: 'ledgerline', stage: 'client_turnstile_token', durationMs: Math.round(clientTurnstileMs) })
      }
      const gate = publicWriteGate(cfg, 'ledgerline', origin)
      if (!gate.ok) return respond(gate.httpStatus, gate.body)
      if (!originAllowed(request, allowed)) return respond(403, { status: 'forbidden' })
      const values = {
        fullName: cleanText(body.fullName, 200), workEmail: cleanText(body.workEmail, 254),
        company: cleanText(body.company, 250), phoneNumber: body.phoneNumber ? cleanText(body.phoneNumber, 50) : null,
        idempotencyKey: typeof body.idempotencyKey === 'string' && ENQUIRY_UUID.test(body.idempotencyKey) ? body.idempotencyKey.toLowerCase() : '',
        token: cleanText(body.turnstileToken, 2048),
      }
      const email = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(values.workEmail)
      const fields = ['fullName','workEmail','company','idempotencyKey'].filter((key) => !values[key])
      if (!values.token) fields.push('turnstileToken')
      if (!email && values.workEmail) fields.push('workEmail')
      if (body.phoneNumber && !values.phoneNumber) fields.push('phoneNumber')
      if (fields.length) return respond(400, { status: 'invalid', fields: [...new Set(fields)] })
      const resources = getResources()
      const store = resources.stores?.ledgerline
      if (!store) return respond(503, { status: 'unavailable' })
      const enquiries = new EnquiriesStore(store, { log })
      let row
      const { service } = serviceFrom(resources, current, log)
      const ip = clientIp(request)
      const rate = await timed(log, 'rate_limit', () => service.rateLimited('ledgerline', 'enquiry', ip || 'unknown'))
      if (rate.limited) return respond(429, { status: 'rate_limited', retryAfterSeconds: rate.retryAfterSeconds })
      const verified = await timed(log, 'turnstile_verify', () => service.verifyTurnstile({ token: values.token, remoteIp: ip, idempotencyKey: values.idempotencyKey, expectedHostnames: siteTurnstileHostnames(allowed) }))
      if (!verified.ok) return respond(verified.reason === 'unavailable' ? 503 : 403, { status: verified.reason === 'unavailable' ? 'verification_unavailable' : 'verification_failed' })
      try {
        const result = await enquiries.insert({ site: 'ledgerline', source: 'homepage_popup', fullName: values.fullName, workEmail: values.workEmail, company: values.company, phoneNumber: values.phoneNumber, assignedTo: ENQUIRY_EMAIL, idempotencyKey: values.idempotencyKey })
        row = result.rows?.[0]
      } catch (err) {
        if (!(err instanceof ConflictError)) throw err
        row = await enquiries.byKey(values.idempotencyKey)
        if (!row) throw err
      }
      if (!row) row = await enquiries.byKey(values.idempotencyKey)
      if (!row) throw new Error('enquiry_persistence_unconfirmed')
      if (row && row.email_status === 'pending') await publishEnquiryNotice(row, resources, log)
      return respond(200, { status: 'received' })
    } catch (err) {
      log.error('v2_enquiry_error', { code: errorCode(err), site: 'ledgerline' })
      return respond(500, { status: 'error' })
    } finally {
      log.info('v2_enquiry_stage', { site: 'ledgerline', stage: 'http_total', durationMs: Math.round(performance.now() - requestStarted) })
    }
  }
}

async function timed(log, stage, operation) {
  const started = performance.now()
  try { return await operation() }
  finally { log.info('v2_enquiry_stage', { site: 'ledgerline', stage, durationMs: Math.round(performance.now() - started) }) }
}

async function publishEnquiryNotice(row, resources, log) {
  if (typeof resources.enqueueEnquiryNotification !== 'function') {
    log.warn('v2_enquiry_queue_unavailable', { site: 'ledgerline', status: row.email_status })
    return false
  }
  try {
    await timed(log, 'queue_publish', () => resources.enqueueEnquiryNotification(row.enquiry_id))
    return true
  } catch (err) {
    // The SQL row is already durable. The recovery timer re-enqueues pending rows.
    log.warn('v2_enquiry_queue_publish_failed', { site: 'ledgerline', code: errorCode(err) })
    return false
  }
}

/** Azure Queue consumer; personal enquiry and assessment details remain in SQL. */
export function makeV2EnquiryNotificationHandler(getResources, env = () => process.env) {
  return async (message, context) => {
    const log = createLogger(context)
    const started = performance.now()
    try {
      const body = typeof message === 'string' ? JSON.parse(message) : message
      if (body && Object.keys(body).length === 3 && body.type === 'opportunity_assessment' && body.version === 1 && ENQUIRY_UUID.test(body.assessmentId || '')) {
        const settings = env()
        if (settings.LEDGERLINE_CALCULATOR_PROCESSING_ENABLED !== 'true' || settings.LEDGERLINE_CALCULATOR_EMERGENCY_STOP === 'true') {
          log.info('v2_opportunity_assessment_paused', { status: 'feature_disabled' })
          return
        }
        const resources = getResources()
        resources.mail ||= resources.getToken ? graphClient(resources.getToken) : null
        if (!resources.mail) throw new Error('graph_unconfigured')
        await processOpportunityAssessmentMessage(body, resources, env(), log)
        return
      }
      if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 || typeof body.enquiryId !== 'string') throw new Error('invalid_enquiry_message')
      const id = body?.enquiryId
      if (!ENQUIRY_UUID.test(id || '')) throw new Error('invalid_enquiry_message')
      const cfg = readV2Config(env())
      const resources = getResources()
      const repo = new EnquiriesStore(resources.stores?.ledgerline, { log })
      const row = await repo.byId(id)
      if (!row || row.email_status === 'sent' || row.email_status === 'unknown') return
      const outcome = await sendEnquiryNotice(row, resources, cfg, log)
      if (outcome.status === 'failed' && outcome.retryable) throw new Error('enquiry_notification_retryable')
    } catch (err) {
      log.error('v2_enquiry_notification_failed', { code: errorCode(err), site: 'ledgerline' })
      throw err
    } finally {
      log.info('v2_enquiry_stage', { site: 'ledgerline', stage: 'notification_worker', durationMs: Math.round(performance.now() - started) })
    }
  }
}

/** Recovery for durable SQL rows whose queue publish failed or was lost. */
export function makeV2EnquiryNotificationRecoveryHandler(getResources, env = () => process.env) {
  return async (_timer, context) => {
    const log = createLogger(context)
    const started = performance.now()
    try {
      const resources = getResources()
      const repo = new EnquiriesStore(resources.stores?.ledgerline, { log })
      const legacyRows = await repo.pendingNotifications(20)
      let assessmentRows = []
      const settings = env()
      if (settings.LEDGERLINE_CALCULATOR_PROCESSING_ENABLED === 'true' && settings.LEDGERLINE_CALCULATOR_EMERGENCY_STOP !== 'true') {
        try { assessmentRows = await repo.recoverableAssessments(20) }
        catch (err) { log.warn('v2_assessment_recovery_unavailable', { code: errorCode(err) }) }
      }
      const rows = [...legacyRows.map((row) => ({ notification_type: 'enquiry', notification_id: row.enquiry_id })), ...assessmentRows]
      let queued = 0
      for (const row of rows) {
        if (row.notification_type === 'opportunity_assessment') {
          try {
            if (typeof resources.enqueueEnquiryNotification !== 'function') throw new Error('queue_unavailable')
            await resources.enqueueEnquiryNotification({ type: 'opportunity_assessment', version: 1, assessmentId: row.notification_id })
            queued++
          } catch (err) { log.warn('v2_assessment_recovery_publish_failed', { code: errorCode(err) }) }
        } else if (await publishEnquiryNotice({ enquiry_id: row.notification_id }, resources, log)) queued++
      }
      log.info('v2_enquiry_recovery_complete', { site: 'ledgerline', count: rows.length, status: queued })
    } catch (err) {
      log.error('v2_enquiry_recovery_failed', { code: errorCode(err), site: 'ledgerline' })
    } finally {
      log.info('v2_enquiry_stage', { site: 'ledgerline', stage: 'recovery_total', durationMs: Math.round(performance.now() - started) })
    }
  }
}

/** Authenticated portal read and status update API. */
export function makeV2StaffEnquiriesHandler(getResources, env = () => process.env) {
  return async (request, context) => {
    const log = createLogger(context)
    try {
      const cfg = readV2Config(env())
      const denied = staffUnauthorized(request, cfg)
      if (denied) return denied
      const store = getResources().stores?.ledgerline
      if (!store) return json(503, { status: 'unconfigured' })
      const repo = new EnquiriesStore(store)
      const url = new URL(request.url)
      if (request.method === 'GET') {
        const limit = Math.min(5000, Math.max(1, Number(url.searchParams.get('limit')) || 50))
        const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0)
        const result = await repo.list({ status: url.searchParams.get('status') || '', from: url.searchParams.get('from') || '', to: url.searchParams.get('to') || '', search: (url.searchParams.get('search') || '').slice(0, 200), offset, limit })
        return json(200, { status: 'ok', ...result, total: Number(result.summary?.total || 0) })
      }
      if (request.method === 'PATCH') {
        const body = await request.json().catch(() => null)
        if (!ENQUIRY_UUID.test(body?.enquiryId || '') || !['new','contacted','closed'].includes(body?.enquiryStatus)) return json(400, { status: 'invalid' })
        const result = await repo.setStatus(body.enquiryId, body.enquiryStatus)
        return result.rows?.[0] ? json(200, { status: 'ok', enquiry: result.rows[0] }) : json(404, { status: 'not_found' })
      }
      return json(405, { status: 'method_not_allowed' })
    } catch (err) {
      log.error('v2_staff_enquiries_error', { code: errorCode(err) })
      return json(500, { status: 'error' })
    }
  }
}

export function makeV2StaffEnquiryRetryHandler(getResources, env = () => process.env) {
  return async (request, context) => {
    const log = createLogger(context)
    try {
      const cfg = readV2Config(env())
      const denied = staffUnauthorized(request, cfg)
      if (denied) return denied
      const resources = getResources()
      const id = request.params?.enquiryId || ''
      if (!ENQUIRY_UUID.test(id)) return json(400, { status: 'invalid' })
      const repo = new EnquiriesStore(resources.stores?.ledgerline)
      const row = await repo.byId(id)
      if (!row) return json(404, { status: 'not_found' })
      if (row.email_status !== 'failed' || row.email_attempts >= 3) return json(409, { status: 'not_retryable' })
      const outcome = await sendEnquiryNotice({ ...row, email_status: 'failed' }, resources, cfg, log)
      return ['sent', 'unknown', 'failed'].includes(outcome.status)
        ? json(200, { status: 'ok', emailStatus: outcome.status })
        : json(409, { status: 'not_retryable' })
    } catch (err) {
      log.error('v2_enquiry_retry_error', { code: errorCode(err) })
      return json(500, { status: 'error' })
    }
  }
}

export function serviceFrom(resources, env, log) {
  const cfg = readV2Config(env)
  const v1 = readConfig(env)
  const graph = resources.getToken ? graphClient(resources.getToken) : null
  return {
    cfg,
    service: new V2BookingService({
      store: resources.store,
      stores: resources.stores,
      legacyStore: resources.legacyStore || null,
      calendar: graph,
      mail: graph,
      cfg,
      log,
      verifyTurnstile: (args) => verifyTurnstile({
        token: args.token,
        remoteIp: args.remoteIp,
        idempotencyKey: args.idempotencyKey,
        secret: v1.turnstileSecret,
        expectedHostnames: args.expectedHostnames || [],
        expectedAction: v1.turnstileAction,
        // Existing calculator tabs can keep a pre-hotfix widget action alive
        // until they reload. Keep this legacy compatibility calculator-only.
        expectedActions: args.calculator === true && TURNSTILE_ACTION_NAMES.has(v1.turnstileAction)
          ? [...new Set([v1.turnstileAction, 'opportunity_assessment'])]
          : undefined,
      }),
    }),
  }
}

export function catalog(cfg) {
  return SITES.map((site) => ({
    id: site,
    domain: SITE_DOMAINS[site],
    status: cfg.sites[site].enabled ? 'enabled' : 'switch_off',
    bookings: [],
  }))
}

function siteOrigins(cfg, site) {
  return cfg.sites?.[site]?.origins || []
}

/** CORS only when Origin is on that site's allowlist. Never wildcard; never attach internal error text. */
function v2PublicReply(response, origin, allowedOrigins) {
  return withAllowedOriginCors(response, origin, allowedOrigins)
}

export function makeV2AvailabilityHandler(getResources, env = () => process.env) {
  return async (request, context) => {
    const log = createLogger(context)
    const origin = request.headers.get('origin') || ''
    const url = new URL(request.url)
    const site = url.searchParams.get('site') || ''
    const current = env()
    const cfg = readV2Config(current)
    const allowed = siteOrigins(cfg, site)
    if (String(request.method || '').toUpperCase() === 'OPTIONS') {
      return corsPreflight(origin, allowed)
    }
    try {
      const country = url.searchParams.get('country') || ''
      const timeZone = url.searchParams.get('timeZone') || ''
      const gate = publicWriteGate(cfg, site, origin)
      if (!gate.ok) return json(gate.httpStatus, gate.body)
      const respond = (status, body, headers) => v2PublicReply(json(status, body, headers), origin, allowed)
      const derived = deriveMarket(site, { country })
      if (!derived.ok) return respond(400, { status: 'invalid', fields: ['country'] })
      if (!isValidTimeZone(timeZone)) return respond(400, { status: 'invalid', fields: ['timeZone'] })
      const market = derived.market
      const resources = getResources()
      const { service } = serviceFrom(resources, current, log)
      const result = await service.availability({ site, market, timeZone, ip: clientIp(request) })
      return respond(result.httpStatus, result.body, result.headers)
    } catch (err) {
      log.error('v2_availability_error', { code: errorCode(err), site })
      return v2PublicReply(json(500, { status: 'error' }), origin, allowed)
    }
  }
}

export function makeV2BookingsHandler(getResources, env = () => process.env) {
  return async (request, context) => {
    const log = createLogger(context)
    const origin = request.headers.get('origin') || ''
    const current = env()
    const cfg = readV2Config(current)
    if (String(request.method || '').toUpperCase() === 'OPTIONS') {
      // Site is unknown until the JSON body is read; allow preflight only when Origin matches a configured site.
      const matched = SITES.find((id) => siteOrigins(cfg, id).includes(origin))
      return corsPreflight(origin, matched ? siteOrigins(cfg, matched) : [])
    }
    let body
    try {
      try { body = await request.json() } catch { return json(400, { status: 'invalid', fields: ['body'] }) }
      const site = body?.site || ''
      const allowed = siteOrigins(cfg, site)
      const gate = publicWriteGate(cfg, site, origin)
      if (!gate.ok) return json(gate.httpStatus, gate.body)
      if (!originAllowed(request, allowed)) return json(403, { status: 'forbidden' })
      const respond = (status, bodyJson, headers) => v2PublicReply(json(status, bodyJson, headers), origin, allowed)
      const resources = getResources()
      const { service } = serviceFrom(resources, current, log)
      const result = await service.create({ body, origin, ip: clientIp(request) })
      return respond(result.httpStatus, result.body, result.headers)
    } catch (err) {
      const site = err?.site || (typeof body?.site === 'string' ? body.site : undefined)
      log.error('v2_booking_error', {
        code: errorCode(err),
        errorType: err?.name || 'Error',
        bookingId: err?.bookingId,
        site,
        stage: err?.stage,
      })
      // Origin may be allowed for a site even when create throws; echo CORS only if it matches a site list.
      const matched = SITES.find((id) => siteOrigins(cfg, id).includes(origin))
      return v2PublicReply(json(500, { status: 'error' }), origin, matched ? siteOrigins(cfg, matched) : [])
    }
  }
}

export function makeV2StaffHandler(getResources, env = () => process.env) {
  return async (request, context) => {
    const log = createLogger(context)
    try {
      const current = env()
      const cfg = readV2Config(current)
      const denied = staffUnauthorized(request, cfg)
      if (denied) return denied
      const resources = getResources()
      const url = new URL(request.url)
      const { service } = serviceFrom(resources, current, log)
      const sqlConfigured = Object.values(resources.stores || {}).some(Boolean)
      const report = await service.staffRead({
        date: url.searchParams.get('date') || '',
        site: url.searchParams.get('site') || '',
        assignee: url.searchParams.get('assignee') || '',
      })
      const sites = catalog(cfg).map((site) => {
        const failed = report.unavailable.includes(site.id)
        const rows = report.bookings.filter((row) => row.site === site.id)
        const legacyReadError = site.id === 'qvm' ? (report.legacyReadError || '') : ''
        return {
          ...site,
          bookings: failed ? rows.filter((row) => row.source === 'legacy-v1') : rows,
          readError: failed ? 'unavailable' : '',
          legacyReadError,
        }
      })
      const missing = sqlConfigured ? [] : ['BOOKING_SQL_SERVER']
      const legacyMissing = report.legacyMissing || []
      const status = (report.unavailable.length || report.legacyUnavailable)
        ? 'partial'
        : (missing.length && !report.bookings.length ? 'unconfigured' : 'ok')
      return json(200, {
        status,
        missing,
        legacyMissing,
        legacyReadError: report.legacyReadError || '',
        legacyUnavailable: Boolean(report.legacyUnavailable),
        sites,
        legacyReadOnly: true,
      })
    } catch (err) {
      log.error('v2_staff_error', { code: errorCode(err) })
      return json(500, { status: 'error' })
    }
  }
}

export function makeV2StaffDetailHandler(getResources, env = () => process.env) {
  return async (request, context) => {
    const log = createLogger(context)
    try {
      const current = env()
      const cfg = readV2Config(current)
      const denied = staffUnauthorized(request, cfg)
      if (denied) return denied
      const resources = getResources()
      if (!resources.stores?.[request.params.site]) return json(503, { status: 'unconfigured', missing: ['BOOKING_SQL_SERVER'] })
      const { service } = serviceFrom(resources, current, log)
      const result = await service.staffDetail(request.params.site, request.params.bookingId)
      const httpStatus = result.status === 'ok' ? 200 : result.status === 'unavailable' ? 503 : 404
      return json(httpStatus, result)
    } catch (err) {
      log.error('v2_staff_detail_error', { code: errorCode(err) })
      return json(500, { status: 'error' })
    }
  }
}

/** Settles expired v2 locks and looks up unconfirmed meetings. Does not create a second event. */
export function makeV2ReconcileHandler(getResources, env = () => process.env) {
  return async (_timer, context) => {
    const log = createLogger(context)
    try {
      const resources = getResources()
      if (!resources.storageConfigured) {
        log.warn('v2_reconcile_skipped', { reason: 'storage_not_configured' })
        return
      }
      const { service } = serviceFrom(resources, env(), log)
      await service.reconcile()
    } catch (err) {
      log.error('v2_reconcile_failed', { code: errorCode(err) })
    }
  }
}

/** Lists existing Microsoft Bookings appointments. It does not create or copy meetings. */
export function makeV2MicrosoftBookingsHandler(getResources, env = () => process.env) {
  return async (request, context) => {
    const log = createLogger(context)
    try {
      const cfg = readV2Config(env())
      const denied = staffUnauthorized(request, cfg)
      if (denied) return denied
      const resources = getResources()
      const result = await readMicrosoftBookings({
        businessId: cfg.bookingsBusinessId,
        getToken: resources.getToken,
      })
      return json(200, { status: result.configured ? 'ok' : 'unconfigured', ...result })
    } catch (err) {
      log.error('v2_microsoft_bookings_error', { code: errorCode(err) })
      return json(200, { status: 'read_failed', readOnly: true, appointments: [] })
    }
  }
}

/**
 * Staff-only read of whether a v2 calendar event exists for a booking id.
 * Uses the same findByBooking Graph lookup as ensureMeeting. Does not create events,
 * send mail, or read/write SQL.
 */
export function makeV2MeetingLookupHandler(getResources, env = () => process.env) {
  return async (request, context) => {
    const log = createLogger(context)
    const bookingId = request.params?.bookingId || ''
    try {
      const cfg = readV2Config(env())
      const denied = staffUnauthorized(request, cfg)
      if (denied) return denied
      if (!/^[0-9a-f-]{36}$/i.test(bookingId)) return json(400, { status: 'invalid', fields: ['bookingId'] })
      const resources = getResources()
      const calendar = resources.v2Calendar || (resources.getToken ? graphClient(resources.getToken) : null)
      if (!calendar?.findByBooking) {
        return json(503, { status: 'unconfigured', missing: ['AZURE_CLIENT_ID'] })
      }
      log.info('v2_meeting_lookup', { bookingId, stage: 'find_by_booking' })
      try {
        const rows = await calendar.findByBooking(cfg.organizerMailbox, bookingId)
        const live = (rows || []).filter((event) => !event.isCancelled)
        return json(200, {
          status: 'ok',
          found: live.length > 0,
          httpStatus: 200,
          graphCode: '',
        })
      } catch (err) {
        if (err instanceof GraphError) {
          log.error('v2_meeting_lookup_error', {
            bookingId,
            stage: 'find_by_booking',
            code: errorCode(err),
            httpStatus: err.status || 0,
          })
          return json(200, {
            status: 'graph_error',
            found: false,
            httpStatus: err.status || 0,
            graphCode: String(err.code || 'error'),
          })
        }
        throw err
      }
    } catch (err) {
      log.error('v2_meeting_lookup_error', { bookingId, stage: 'handler', code: errorCode(err) })
      return json(500, { status: 'error' })
    }
  }
}

/** Reads an existing v1 private note. Does not create or update calendar events. */
export function makeV2LegacyNoteHandler(getResources, env = () => process.env) {
  return async (request, context) => {
    const log = createLogger(context)
    try {
      const cfg = readV2Config(env())
      const denied = staffUnauthorized(request, cfg)
      if (denied) return denied
      const resources = getResources()
      if (!resources.calendar) return json(503, { status: 'unconfigured', missing: ['AZURE_CLIENT_ID'] })
      const bookingId = request.params.bookingId
      if (!/^[0-9a-f-]{36}$/i.test(bookingId || '')) return json(400, { status: 'invalid' })
      const found = await resources.calendar.findEventsByProperty(`${bookingId}-note`, NOTE_PROPERTY_ID, 'id,isCancelled,body')
      const note = (found || []).find((event) => !event.isCancelled)
      if (!note) return json(200, { status: 'not_found' })
      return json(200, {
        status: 'recovered',
        eventIdPresent: Boolean(note.id),
        body: note.body?.content || note.bodyPreview || '',
      })
    } catch (err) {
      log.error('v2_legacy_note_error', { code: errorCode(err) })
      return json(500, { status: 'error' })
    }
  }
}
