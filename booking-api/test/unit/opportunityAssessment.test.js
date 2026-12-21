import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { GraphError } from '../../src/lib/graph.js'
import { calculateOpportunity, validateCalculatorInputs } from '../../src/lib/v2/calculatorModel.js'
import { graphClient, makeV2EnquiryNotificationHandler, serviceFrom } from '../../src/lib/v2/handlers.js'
import { ASSESSMENT_PDF_SECTIONS, ASSESSMENT_PDF_TEMPLATE_VERSION, generateOpportunityAssessmentPdf, MAX_ASSESSMENT_PDF_BYTES } from '../../src/lib/v2/opportunityAssessmentPdf.js'
import { boundedCalculatorLimit, makeCalculatorAssessmentPdfHandler, makeOpportunityAssessmentSubmissionHandler, processOpportunityAssessmentMessage } from '../../src/lib/v2/opportunityAssessmentHandlers.js'
import { OpportunityAssessmentStore } from '../../src/lib/v2/opportunityAssessmentStore.js'
import { ASSESSMENT_BOOKING_URL, ASSESSMENT_HTML_TEMPLATE_VERSION, renderOpportunityAssessmentEmail } from '../../src/lib/v2/opportunityAssessmentEmail.js'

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

test('HTML renderer covers all markets, five report sections, safe text and bounded payloads', () => {
  for (const country of ['AU', 'US', 'SG', 'IN']) {
    for (const invoices of [0, 1000]) {
      const snapshot = calculateOpportunity(input(country, invoices))
      const html = renderOpportunityAssessmentEmail({
        audience: 'customer', customer: { full_name: '<script>alert(1)</script> & Co' }, snapshot,
        assessmentId: '11111111-1111-4111-8111-111111111111', receivedAt: '2026-12-20T00:00:00Z',
      })
      const locale = { AU: 'en-AU', US: 'en-US', SG: 'en-SG', IN: 'en-IN' }[country]
      assert.ok(html.includes(snapshot.inputs.currency), `${country} currency label`)
      const symbol = { AU: 'A$', US: 'US$', SG: 'S$', IN: '₹' }[country]
      const annualNet = snapshot.metrics.annual.net
      const expectedAnnualNet = `${annualNet < 0 ? '-' : ''}${symbol}${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.abs(annualNet))}`
      assert.ok(html.includes(expectedAnnualNet), `${country} saved annual net value`)
      assert.ok(html.includes(`${snapshot.metrics.annual.days.toLocaleString('en')} days`), `${country} saved annual days`)
      for (const section of ['01 | Financial value', '02 | Employee well-being and empowerment', '03 | Finance excellence', '04 | The cost of waiting', '05 | From opportunity to outcome']) assert.ok(html.includes(section), section)
      assert.match(html, /AI should remove the burden of repetitive work, not the value of the employee\./)
      assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; Co/)
      assert.doesNotMatch(html, /<script>/i)
      assert.ok(html.includes(ASSESSMENT_BOOKING_URL))
      assert.doesNotMatch(html, /webdeployment\.highvolt\.tech|Internal lead intelligence|assessmentId/i)
      assert.ok(Buffer.byteLength(html) < 100_000)
    }
  }
  const zero = calculateOpportunity(input('AU', 0))
  assert.match(renderOpportunityAssessmentEmail({ audience: 'customer', customer: {}, snapshot: zero, assessmentId: 'x', receivedAt: '' }), /-A\$500/)
  const breakEven = calculateOpportunity({ ...input('AU', 1000), cost: 900 })
  assert.ok(Math.abs(breakEven.metrics.net) < 1e-9)
  const legacySnapshot = { ...calculateOpportunity(input('US')), reportTemplateVersion: 'ledgerline-assessment-v1' }
  assert.match(renderOpportunityAssessmentEmail({ audience: 'customer', customer: {}, snapshot: legacySnapshot, assessmentId: 'legacy', receivedAt: '' }), /Annual net opportunity/)
  const longName = '李'.repeat(160)
  const internal = renderOpportunityAssessmentEmail({ audience: 'arup', customer: { full_name: longName, company: '例示会社' }, snapshot: calculateOpportunity(input()), assessmentId: 'id', receivedAt: '' })
  assert.ok(internal.includes(longName))
  assert.match(internal, /webdeployment\.highvolt\.tech/)
  assert.match(internal, /Country \/ currency/)
  assert.match(internal, /Potential ROI/)
})

test('valid reductions absent from saved sensitivity are explicitly unavailable without fabricated values', () => {
  for (const reduction of [0, 23, 100]) {
    const snapshot = calculateOpportunity({ ...input(), reduction })
    const html = renderOpportunityAssessmentEmail({ audience: 'customer', customer: {}, snapshot, assessmentId: 'id', receivedAt: '' })
    assert.match(html, new RegExp(`The selected ${reduction}% reduction is not stored`))
    assert.match(html, new RegExp(`Not stored at ${reduction}% reduction`))
    assert.match(html, /Annual sensitivity at selected volume/)
    assert.match(html, /30% time reduction/)
    assert.match(html, /80% time reduction/)
  }
})

test('unit pricing retains fractional currency and the booking link matches the live calculator destination', () => {
  const snapshot = { ...calculateOpportunity(input('AU')), assumptions: { ...calculateOpportunity(input('AU')).assumptions, variableCost: 0.25 } }
  const html = renderOpportunityAssessmentEmail({ audience: 'customer', customer: {}, snapshot, assessmentId: 'id', receivedAt: '' })
  assert.match(html, /A\$0\.25/)
  assert.equal(ASSESSMENT_BOOKING_URL, 'https://www.quantumledgerline.com/book-demo')
  assert.ok(html.includes('https://www.quantumledgerline.com/book-demo'))
  assert.doesNotMatch(html, />L<|Quantum LedgerLine[\s\S]{0,150}border:2px solid/)
})

test('HTML renderer rejects absent and invalid financial model values instead of substituting zero', () => {
  const snapshot = calculateOpportunity(input())
  const render = (data) => renderOpportunityAssessmentEmail({ audience: 'customer', customer: {}, snapshot: data, assessmentId: 'id', receivedAt: '' })
  assert.throws(() => render({ ...snapshot, metrics: { ...snapshot.metrics, annual: { ...snapshot.metrics.annual, net: undefined } } }), /assessment_snapshot_invalid/)
  assert.throws(() => render({ ...snapshot, metrics: { ...snapshot.metrics, net: Number.NaN } }), /assessment_snapshot_invalid/)
  assert.throws(() => render({ ...snapshot, inputs: { ...snapshot.inputs, currency: 'XYZ' } }), /assessment_snapshot_invalid/)
})

test('Graph mail client emits HTML body and no attachment property for assessment messages', async () => {
  let graphPayload
  const client = graphClient(async () => 'synthetic-token', async (_url, options) => {
    graphPayload = JSON.parse(options.body)
    return new Response(null, { status: 204 })
  })
  await client.sendMail({ sender: 'support@highvolt.tech', to: 'sample@example.test', subject: 'Assessment', body: '<p>Five sections</p>', bodyContentType: 'HTML', idempotencyKey: 'synthetic-id' })
  assert.equal(graphPayload.message.body.contentType, 'HTML')
  assert.equal(graphPayload.message.body.content, '<p>Five sections</p>')
  assert.equal(Object.hasOwn(graphPayload.message, 'attachments'), false)
})

test('notification worker accepts the exact three-field calculator queue contract', async () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const row = { assessment_id: id, full_name: 'Example', company: 'Example Co', work_email: 'sample@example.test', snapshot_json: JSON.stringify(calculateOpportunity(input())), created_at: new Date().toISOString(), customer_email_status: 'pending', customer_email_attempts: 0, arup_email_status: 'pending', arup_email_attempts: 0 }
  const sent = []
  const store = { async query({ statements }) { const sql = statements[0].sql; const params = statements[0].params || {}; if (sql.includes('SELECT TOP (1) *')) return { rows: [structuredClone(row)] }; if (sql.includes("SET customer_email_status='sending'")) { row.customer_email_status = 'sending'; row.customer_email_attempts++; return { rows: [structuredClone(row)] } }; if (sql.includes("SET arup_email_status='sending'")) { row.arup_email_status = 'sending'; row.arup_email_attempts++; return { rows: [structuredClone(row)] } }; if (sql.includes('SET customer_email_status=@status')) row.customer_email_status = params.status; if (sql.includes('SET arup_email_status=@status')) row.arup_email_status = params.status; return { rows: [] } } }
  const handler = makeV2EnquiryNotificationHandler(() => ({ stores: { ledgerline: store }, mail: { async sendMail(message) { sent.push(message) } } }), () => ({ LEDGERLINE_CALCULATOR_PROCESSING_ENABLED: 'true' }))
  await handler({ type: 'opportunity_assessment', version: 1, assessmentId: id }, { log() {}, warn() {}, error() {} })
  assert.deepEqual(sent.map((message) => message.to), ['sample@example.test', 'arup@highvolt.tech'])
  assert.ok(sent.every((message) => message.bodyContentType === 'HTML'))
  await assert.rejects(handler({ type: 'opportunity_assessment', version: 1 }, { log() {}, warn() {}, error() {} }), /invalid_enquiry_message/)
})

test('disabled calculator processing acknowledges calculator work without disturbing ordinary enquiries', async () => {
  const handler = makeV2EnquiryNotificationHandler(() => { throw new Error('paused calculator should not load resources') }, () => ({}))
  await assert.doesNotReject(handler({ type: 'opportunity_assessment', version: 1, assessmentId: '11111111-1111-4111-8111-111111111111' }, { log() {}, warn() {}, error() {} }))
})

test('HTML rendering failure is recorded as terminal and sends no partial message', async () => {
  const id = '44444444-4444-4444-8444-444444444444'
  const row = { assessment_id: id, full_name: 'Synthetic Customer', company: 'Synthetic Co', work_email: 'synthetic@example.test', snapshot_json: '{}', created_at: new Date().toISOString(), customer_email_status: 'pending', customer_email_attempts: 0, arup_email_status: 'pending', arup_email_attempts: 0 }
  let sends = 0
  const store = { async query({ statements }) { const sql = statements[0].sql; const params = statements[0].params || {}; if (sql.includes('SELECT TOP (1) *')) return { rows: [structuredClone(row)] }; if (sql.includes("SET customer_email_status='sending'")) { row.customer_email_status = 'sending'; return { rows: [structuredClone(row)] } }; if (sql.includes('SET customer_email_status=@status')) { row.customer_email_status = params.status; return { rows: [] } }; return { rows: [] } } }
  await processOpportunityAssessmentMessage({ type: 'opportunity_assessment', version: 1, assessmentId: id }, { stores: { ledgerline: store }, mail: { async sendMail() { sends++ } } }, { LEDGERLINE_CALCULATOR_PROCESSING_ENABLED: 'true' }, { info() {}, warn() {}, error() {} })
  assert.equal(sends, 0)
  assert.equal(row.customer_email_status, 'failed')
})

test('malformed customer snapshot is contained and the independent Arup recipient is still processed', async () => {
  const id = '44444444-4444-4444-8444-444444444445'
  const row = { assessment_id: id, full_name: 'Synthetic Customer', company: 'Synthetic Co', work_email: 'synthetic@example.test', snapshot_json: '{broken', created_at: new Date().toISOString(), customer_email_status: 'pending', customer_email_attempts: 0, arup_email_status: 'pending', arup_email_attempts: 0 }
  const sent = []
  const store = { async query({ statements }) { const sql = statements[0].sql; const params = statements[0].params || {}; if (sql.includes('SELECT TOP (1) *')) return { rows: [structuredClone(row)] }; if (sql.includes("SET customer_email_status='sending'")) { row.customer_email_status = 'sending'; row.customer_email_attempts++; return { rows: [structuredClone(row)] } }; if (sql.includes('SET customer_email_status=@status')) { row.customer_email_status = params.status; return { rows: [] } }; if (sql.includes("SET arup_email_status='sending'")) { row.arup_email_status = 'sending'; row.arup_email_attempts++; return { rows: [structuredClone(row)] } }; if (sql.includes('SET arup_email_status=@status')) { row.arup_email_status = params.status; return { rows: [] } }; return { rows: [] } } }
  await processOpportunityAssessmentMessage({ type: 'opportunity_assessment', version: 1, assessmentId: id }, { stores: { ledgerline: store }, mail: { async sendMail(message) { sent.push(message.to) } } }, { LEDGERLINE_CALCULATOR_PROCESSING_ENABLED: 'true' }, { info() {}, warn() {}, error() {} })
  assert.equal(row.customer_email_status, 'failed')
  assert.equal(row.arup_email_status, 'failed')
  assert.deepEqual(sent, [])
  assert.equal(row.customer_email_attempts, 1)
  assert.equal(row.arup_email_attempts, 1)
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

test('worker sends independent versioned HTML reports and preserves ambiguous outcomes without attachments', async () => {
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
      else if (sql.includes('SET arup_email_status=@status')) {
        if (failArupSuccessStatus && statements[0].params.status === 'sent') { failArupSuccessStatus = false; throw new Error('injected_sql_status_failure') }
        row.arup_email_status = statements[0].params.status
      }
      return { rows: [] }
    },
  }
  const sent = []
  let failArupSuccessStatus = true
  const logs = []
  const resources = { stores: { ledgerline: store }, mail: { async sendMail(message) {
    sent.push(message)
    if (message.to === 'sample.customer@example.com') throw new GraphError('timeout', { retryable: true, uncertain: true })
  } } }
  await processOpportunityAssessmentMessage({ type: 'opportunity_assessment', version: 1, assessmentId: row.assessment_id }, resources, { LEDGERLINE_CALCULATOR_PROCESSING_ENABLED: 'true' }, { info: (_name, record) => logs.push(record), warn: () => {} })
  assert.equal(sent.length, 2)
  assert.equal(sent[0].bodyContentType, 'HTML')
  assert.equal(sent[1].bodyContentType, 'HTML')
  assert.match(sent[0].subject, /Executive Opportunity Assessment \| Example Company/)
  assert.match(sent[1].subject, /Proof of Concept Enquiry \| Example Company \|/)
  assert.equal(Object.hasOwn(sent[0], 'attachments'), false)
  assert.equal(Object.hasOwn(sent[1], 'attachments'), false)
  assert.match(sent[0].body, /01 \| Financial value/)
  assert.match(sent[0].body, /05 \| From opportunity to outcome/)
  assert.match(sent[1].body, /Internal lead intelligence/)
  assert.equal(row.customer_email_status, 'unknown')
  assert.equal(row.arup_email_status, 'unknown', 'Graph accepted but SQL status update failed')
  assert.equal(row.customer_email_attempts, 1)
  assert.equal(row.arup_email_attempts, 1)
  assert.ok(logs.filter((item) => item.templateVersion === ASSESSMENT_HTML_TEMPLATE_VERSION).length >= 1)
  await processOpportunityAssessmentMessage({ type: 'opportunity_assessment', version: 1, assessmentId: row.assessment_id }, resources, { LEDGERLINE_CALCULATOR_PROCESSING_ENABLED: 'true' }, { info: () => {}, warn: () => {} })
  assert.equal(sent.length, 2, 'duplicate queue delivery must not resend either recipient')
})

test('worker interruption after customer acceptance leaves Arup pending for independent recovery', async () => {
  const id='33333333-3333-4333-8333-333333333333'; const snap=calculateOpportunity(input());
  const row={assessment_id:id,full_name:'Sample Customer',company:'Example Company',work_email:'sample.customer@example.com',snapshot_json:JSON.stringify(snap),created_at:new Date().toISOString(),customer_email_status:'pending',customer_email_attempts:0,arup_email_status:'pending',arup_email_attempts:0}
  let interruptArup=true; const sent=[]
  const store={async query({statements}){const sql=statements[0].sql;const p=statements[0].params||{};
    if(sql.includes('SELECT TOP (1) *'))return{rows:[structuredClone(row)]}
    if(sql.includes("SET customer_email_status='sending'")){if(row.customer_email_status!=='pending')return{rows:[]};row.customer_email_status='sending';row.customer_email_attempts++;return{rows:[structuredClone(row)]}}
    if(sql.includes("SET arup_email_status='sending'")){if(interruptArup){interruptArup=false;throw new Error('injected_worker_interruption')}if(row.arup_email_status!=='pending')return{rows:[]};row.arup_email_status='sending';row.arup_email_attempts++;return{rows:[structuredClone(row)]}}
    if(sql.includes('SET customer_email_status=@status'))row.customer_email_status=p.status
    if(sql.includes('SET arup_email_status=@status'))row.arup_email_status=p.status
    return{rows:[]}
  }}
  const resources={stores:{ledgerline:store},mail:{async sendMail(m){sent.push(m.to)}}};
  const message={type:'opportunity_assessment',version:1,assessmentId:id};const env={LEDGERLINE_CALCULATOR_PROCESSING_ENABLED:'true'};const log={info(){},warn(){}}
  await assert.rejects(processOpportunityAssessmentMessage(message,resources,env,log))
  assert.equal(row.customer_email_status,'sent');assert.equal(row.arup_email_status,'pending');assert.deepEqual(sent,['sample.customer@example.com'])
  await processOpportunityAssessmentMessage(message,resources,env,log)
  assert.equal(row.customer_email_attempts,1);assert.equal(row.arup_email_status,'sent');assert.deepEqual(sent,['sample.customer@example.com','arup@highvolt.tech'])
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
  const identity='reviewer@example.test'; const identityTime=String(Date.now()); const signature=createHmac('sha256','staff-token').update(`pdf\n${identity}\n${identityTime}`).digest('hex')
  const repeated = await limited(makeRequest({ authorization: 'Bearer staff-token', 'x-staff-identity': identity, 'x-staff-identity-time': identityTime, 'x-staff-identity-signature': signature }))
  assert.equal(repeated.status, 429)
  assert.equal(calls, 0)
})

test('PDF generation failure releases its distributed SQL slot', async () => {
  const id='11111111-1111-4111-8111-111111111111'; const calls=[]
  const store={async query({statements}) { const s=statements[0].sql; calls.push(s); if(s.includes('SELECT TOP (1) *')) return {rows:[{assessment_id:id,snapshot_json:JSON.stringify(calculateOpportunity(input())),created_at:new Date().toISOString()}]}; if(s.includes('opportunity_pdf_generation_slots')) return {rows:[{slot_id:1}]}; return {rows:[]} }}
  const secret='staff-token'; const identity='a@example.test'; const time=String(Date.now()); const sig=createHmac('sha256',secret).update(`pdf\n${identity}\n${time}`).digest('hex')
  const handler=makeCalculatorAssessmentPdfHandler(()=>({stores:{ledgerline:store}}),()=>({BOOKINGS_PORTAL_API_TOKEN:secret}),{pdfGenerator:async()=>{throw new Error('injected_pdf_failure')}})
  const request=Object.assign(new Request('https://f.test/pdf',{headers:{authorization:`Bearer ${secret}`,'x-staff-identity':identity,'x-staff-identity-time':time,'x-staff-identity-signature':sig}}),{params:{assessmentId:id}})
  assert.equal((await handler(request)).status,500)
  assert.equal(calls.filter((sql)=>sql.includes('holder_id=NULL')).length,1)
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

test('quota settings enforce defaults and every lower/upper bound', () => {
  assert.equal(boundedCalculatorLimit(undefined,20,100),20)
  assert.equal(boundedCalculatorLimit('1',20,100),1)
  assert.equal(boundedCalculatorLimit('100',20,100),100)
  for (const bad of ['0','101','1.5','abc','-1']) assert.equal(boundedCalculatorLimit(bad,20,100),20)
  assert.equal(boundedCalculatorLimit('1',3,10),1)
  assert.equal(boundedCalculatorLimit('10',3,10),10)
  for (const bad of ['0','11','1.2','abc']) assert.equal(boundedCalculatorLimit(bad,3,10),3)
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
  assert.equal(savedSnapshot.reportTemplateVersion, ASSESSMENT_PDF_TEMPLATE_VERSION)
  assert.equal(messages.length, 1)
  assert.deepEqual(messages[0], { type: 'opportunity_assessment', version: 1, assessmentId: response.jsonBody.assessmentId })
})

test('calculator verification diagnostics are private, allowlisted and use an independent Siteverify idempotency key', async () => {
  const requestIdempotencyKey = '22222222-2222-4222-8222-222222222222'
  const token = `private-token-${'x'.repeat(2048 - 'private-token-'.length)}`
  let verifyArgs
  const warnings = []
  const handler = makeOpportunityAssessmentSubmissionHandler(
    () => ({ stores: { ledgerline: { async query() { throw new Error('SQL must not run after verification failure') } } } }),
    () => ({ LEDGERLINE_CALCULATOR_ENABLED: 'true', BOOKING_V2_ENABLED_LEDGERLINE: 'true', BOOKING_ORIGINS_LEDGERLINE: 'https://ledgerline.test' }),
    { serviceFactory: () => ({
      rateLimited: async () => ({ limited: false }),
      verifyTurnstile: async (args) => {
        verifyArgs = args
        return { ok: false, reason: 'action', diagnostics: { errorCodes: ['timeout-or-duplicate', 'not-allowlisted'], hostnameMatched: true, actionMatched: false, expectedAction: 'book_demo', receivedAction: 'opportunity_assessment' } }
      },
    }) },
  )
  const request = new Request('https://function.test/api/v2/calculator/assessments', {
    method: 'POST',
    headers: { origin: 'https://ledgerline.test', 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.8' },
    body: JSON.stringify({ fullName: 'Private Customer', company: 'Private Company', workEmail: 'private.customer@example.com', turnstileToken: token, idempotencyKey: requestIdempotencyKey, inputs: input() }),
  })
  const response = await handler(request, { log() {}, warn: (line) => warnings.push(line), error() {} })
  assert.equal(response.status, 403)
  assert.deepEqual(response.jsonBody, { status: 'verification_failed' })
  assert.notEqual(verifyArgs.idempotencyKey, requestIdempotencyKey)
  assert.match(verifyArgs.idempotencyKey, /^[0-9a-f-]{36}$/i)
  assert.equal(verifyArgs.token, token)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /qvm\.event=v2_calculator_turnstile_failed/)
  assert.match(warnings[0], /reason=action/)
  assert.match(warnings[0], /cloudflareErrorCodes=timeout-or-duplicate/)
  assert.match(warnings[0], /hostnameMatched=true/)
  assert.match(warnings[0], /actionMatched=false/)
  assert.match(warnings[0], /expectedAction=book_demo/)
  assert.match(warnings[0], /receivedAction=opportunity_assessment/)
  assert.match(warnings[0], /tokenLength=2048/)
  for (const privateValue of [token, 'Private Customer', 'Private Company', 'private.customer@example.com', '203.0.113.8', requestIdempotencyKey]) {
    assert.equal(warnings[0].includes(privateValue), false)
  }
})

test('calculator action contract accepts current and pre-hotfix widget actions only on calculator submission', async () => {
  const originalFetch = globalThis.fetch
  const siteverifyActions = []
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
    const form = new URLSearchParams(init.body)
    const receivedAction = form.get('response').split(':').at(-1)
    siteverifyActions.push(receivedAction)
    return new Response(JSON.stringify({ success: true, hostname: 'ledgerline.test', action: receivedAction }), { status: 200 })
  }
  try {
    const env = () => ({
      LEDGERLINE_CALCULATOR_ENABLED: 'true',
      BOOKING_V2_ENABLED_LEDGERLINE: 'true',
      BOOKING_ORIGINS_LEDGERLINE: 'https://ledgerline.test',
      TURNSTILE_SECRET: 'test-secret',
    })
    const store = { async query({ statements }) {
      const params = statements[0].params
      return { rows: [{ result: 'accepted', assessment_id: params.assessmentId }] }
    } }
    let service
    const handler = makeOpportunityAssessmentSubmissionHandler(
      () => ({ store, stores: { ledgerline: store }, enqueueEnquiryNotification: async () => {} }),
      env,
      { serviceFactory: (resources, current, log) => {
        service = serviceFrom(resources, current, log).service
        service.rateLimited = async () => ({ limited: false })
        return service
      } },
    )
    const submit = async (action, keySuffix) => handler(new Request('https://function.test/api/v2/calculator/assessments', {
      method: 'POST',
      headers: { origin: 'https://ledgerline.test', 'content-type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Synthetic User',
        company: 'Synthetic Company',
        workEmail: 'synthetic@example.test',
        turnstileToken: `mock-turnstile:${action}`,
        idempotencyKey: `22222222-2222-4222-8222-22222222222${keySuffix}`,
        inputs: input(),
      }),
    }), { log() {}, warn() {}, error() {} })
    const currentWidget = await submit('book_demo', '1')
    const previousWidget = await submit('opportunity_assessment', '2')
    const unknownWidget = await submit('unexpected_action', '3')
    assert.equal(currentWidget.status, 202, 'the live calculator widget action matches the backend default')
    assert.equal(previousWidget.status, 202, 'an already-open pre-hotfix calculator can finish with its known legacy action')
    assert.equal(unknownWidget.status, 403, 'unrecognized actions remain rejected')
    assert.deepEqual(siteverifyActions, ['book_demo', 'opportunity_assessment', 'unexpected_action'])

    const ordinaryBookingOrEnquiry = await service.verifyTurnstile({
      token: 'mock-turnstile:opportunity_assessment',
      remoteIp: 'unknown',
      idempotencyKey: '33333333-3333-4333-8333-333333333333',
      expectedHostnames: ['ledgerline.test'],
    })
    assert.equal(ordinaryBookingOrEnquiry.reason, 'action', 'non-calculator workflows still require the configured book_demo action')
  } finally {
    globalThis.fetch = originalFetch
  }
})
