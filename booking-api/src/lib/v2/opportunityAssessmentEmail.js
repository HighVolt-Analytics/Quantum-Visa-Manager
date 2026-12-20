export const ASSESSMENT_HTML_TEMPLATE_VERSION = 'ledgerline-executive-html-v1'
export const ASSESSMENT_BOOKING_URL = 'https://www.quantumledgerline.com/book-demo'
export const ASSESSMENT_PORTAL_URL = 'https://webdeployment.highvolt.tech'

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character])

const money = (value, input) => new Intl.NumberFormat(
  ({ AU: 'en-AU', US: 'en-US', SG: 'en-SG', IN: 'en-IN' })[input.country] || 'en',
  { style: 'currency', currency: input.currency, maximumFractionDigits: 0 },
).format(Number(value) || 0)

const number = (value, digits = 1) => new Intl.NumberFormat('en', { maximumFractionDigits: digits }).format(Number(value) || 0)
const safeText = (value) => escapeHtml(value)

function row(label, value) {
  return `<tr><th scope="row" width="48%" style="width:48%;padding:9px 8px;text-align:left;color:#536171;font-size:14px;line-height:1.35;font-weight:500;border-bottom:1px solid #e8edf2;word-break:normal;overflow-wrap:break-word">${safeText(label)}</th><td width="52%" style="width:52%;padding:9px 8px;text-align:right;color:#142437;font-size:14px;line-height:1.35;font-weight:650;border-bottom:1px solid #e8edf2;word-break:normal;overflow-wrap:break-word">${safeText(value)}</td></tr>`
}

function card(title, content) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;table-layout:fixed;margin:20px 0;background:#fff;border:1px solid #e3e9ef;border-radius:12px"><tr><td style="padding:20px 22px"><h2 style="margin:0 0 14px;color:#142437;font-size:18px;line-height:1.35;overflow-wrap:anywhere">${safeText(title)}</h2>${content}</td></tr></table>`
}

function table(rows) {
  return `<table role="table" width="100%" cellpadding="0" cellspacing="0" style="width:100%;table-layout:fixed;border-collapse:collapse">${rows.join('')}</table>`
}

function assessmentSections(snapshot) {
  const i = snapshot.inputs
  const m = snapshot.metrics
  const moneyValue = (value) => money(value, i)
  const hours = `${number(m.annual.hours)} hours / ${number(m.annual.days)} days / ${number(m.fte)} FTE-year`
  const scenarios = (snapshot.sensitivity || []).filter((item) => [100, 500, 1000, 5000].includes(item.invoices))
  const financialRows = [
    row('Monthly invoices', number(i.invoices, 0)),
    row('Minutes per invoice', number(i.minutes)),
    row('Monthly employee cost assumption', moneyValue(i.cost)),
    row('Indicative time reduction', `${number(i.reduction, 0)}%`),
    row('Selected delay period', `${number(i.delay, 0)} months`),
    row('Current annual processing cost', moneyValue(m.annual.cur)),
    row('Projected annual processing cost with LedgerLine', moneyValue(m.annual.nw)),
    row('Annual gross productivity value', moneyValue(m.annual.gross)),
    row('Annual subscription and usage', moneyValue(m.annual.sub)),
    row('Annual net opportunity', moneyValue(m.annual.net)),
    row('Monthly net opportunity', moneyValue(m.net)),
    row('Illustrative return on subscription', `${number(m.roi)}%`),
    row('Cost reduction in this scenario', `${number(m.costReduction)}%`),
  ]
  const capacityRows = [
    row('Hours returned annually', `${number(m.annual.hours)} hours`),
    row('Equivalent working days', `${number(m.annual.days)} days`),
    row('Equivalent annual capacity', `${number(m.fte)} FTE`),
    row('Employee well-being', 'Less repetitive work; outcomes depend on adoption'),
    row('Employee morale', 'More time for meaningful finance work'),
    row('Work-life balance', 'Potentially fewer repetitive peaks to manage'),
    row('Professional development', 'Capacity for review, analysis and growth'),
    row('Employee empowerment', 'People retain judgement and decision-making'),
    row('Sustainable workforce', 'More capacity as invoice volume changes'),
  ]
  const excellenceRows = [
    row('Payment excellence', 'Manual payment cycles → faster, controlled payments'),
    row('Treasury excellence', 'Limited cash visibility → proactive cash-flow projections'),
    row('Accounting excellence', 'Month-end backlog → continuous accounting and faster close'),
    row('Reporting excellence', 'Retrospective reporting → current financial visibility'),
    row('Control excellence', 'Manual verification → automated checks, approvals and audit trails'),
    row('Audit excellence', 'Manual document collection → audit-ready financial records'),
  ]
  const waiting = (snapshot.waiting || []).find((item) => item.months === i.delay) || snapshot.waiting?.[0] || { netValueForgone: 0, hoursForgone: 0, daysForgone: 0 }
  const delayRows = [
    row('Illustrative value delayed', moneyValue(waiting.netValueForgone)),
    row('Capacity delayed', `${number(waiting.hoursForgone)} hours / ${number(waiting.daysForgone)} days`),
    row('Time period modelled', `${number(i.delay, 0)} months`),
    ...snapshot.waiting.map((item) => row(`${number(item.months, 0)}-month scenario`, `${moneyValue(item.netValueForgone)} · ${number(item.hoursForgone)} hours`)),
    row('Value basis', 'Monthly net value floored at zero, multiplied by the delay period'),
  ]
  const roadmapRows = [
    row('01 · Discover', 'Understand finance processes, business priorities and success criteria.'),
    row('02 · Prove', 'Validate the opportunity in a complimentary 14-day proof of concept within an agreed scope.'),
    row('03 · Transform', 'Review demonstrated outcomes and proceed when the business case is proven.'),
  ]
  const sensitivityRows = scenarios.map((scenario) => {
    const value = scenario.annualNet.find((item) => item.reduction === i.reduction)?.value ?? 0
    return row(`${number(scenario.invoices, 0)} invoices / month`, moneyValue(value))
  })
  const chartMax = Math.max(Math.abs(m.annual.cur), Math.abs(m.annual.nw), 1)
  const chart = `<table role="img" aria-label="Annual processing cost comparison" width="100%" cellpadding="0" cellspacing="0" style="width:100%;table-layout:fixed;margin:8px 0 16px"><tr><th scope="row" style="padding:7px 8px;text-align:left;color:#536171;font-size:12px">Current</th><td style="padding:7px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td bgcolor="#c6d2dc" width="${Math.max(2, Math.min(100, Math.abs(m.annual.cur) / chartMax * 100))}%" height="10" style="height:10px;line-height:10px;font-size:1px;border-radius:5px">&nbsp;</td><td style="height:10px;line-height:10px;font-size:1px">&nbsp;</td></tr></table></td><td style="padding:7px 0 7px 8px;text-align:right;color:#142437;font-size:12px">${safeText(moneyValue(m.annual.cur))}</td></tr><tr><th scope="row" style="padding:7px 8px;text-align:left;color:#536171;font-size:12px">Projected</th><td style="padding:7px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td bgcolor="#20a5a0" width="${Math.max(2, Math.min(100, Math.abs(m.annual.nw) / chartMax * 100))}%" height="10" style="height:10px;line-height:10px;font-size:1px;border-radius:5px">&nbsp;</td><td style="height:10px;line-height:10px;font-size:1px">&nbsp;</td></tr></table></td><td style="padding:7px 0 7px 8px;text-align:right;color:#142437;font-size:12px">${safeText(moneyValue(m.annual.nw))}</td></tr></table>`
  return [
    card('01 · Financial value', `<p style="margin:0 0 14px;color:#536171">Your ${safeText(i.countryName)} scenario uses an ${number(i.reduction, 0)}% time-reduction assumption.</p>${chart}${table(financialRows)}<h3 style="margin:18px 0 8px;color:#24384e;font-size:14px">Volume sensitivity · annual net opportunity</h3>${table(sensitivityRows.length ? sensitivityRows : [row('No comparison volumes available', '—')])}`),
    card('02 · Employee well-being & empowerment', `<p style="margin:0 0 14px;color:#536171">Human potential, unlocked. The model estimates ${safeText(hours)} of annual capacity returned. It does not imply headcount reduction or guaranteed cash savings.</p>${table(capacityRows)}<p style="margin:14px 0 0;padding:14px;background:#f3f7fa;border-left:3px solid #20a5a0;color:#35495e">“AI should remove the burden of repetitive work, not the value of the employee.”</p>`),
    card('03 · Finance excellence', `<p style="margin:0 0 14px;color:#536171">Beyond transactional finance. Potential operating improvements to validate during discovery:</p>${table(excellenceRows)}`),
    card('04 · The cost of waiting', `<p style="margin:0 0 14px;color:#536171">A timing view based on the selected ${number(i.delay, 0)}-month delay assumption:</p>${table(delayRows)}`),
    card('05 · From opportunity to outcome', `<p style="margin:0 0 14px;color:#536171">A clear path to finance excellence:</p>${table(roadmapRows)}`),
  ].join('')
}

export function renderOpportunityAssessmentEmail({ audience, customer, snapshot, assessmentId, receivedAt, bookingUrl = ASSESSMENT_BOOKING_URL }) {
  if (!['customer', 'arup'].includes(audience)) throw new Error('assessment_email_audience_invalid')
  if (!snapshot?.inputs || !snapshot?.metrics || !Array.isArray(snapshot?.waiting)) throw new Error('assessment_snapshot_invalid')
  if (bookingUrl !== ASSESSMENT_BOOKING_URL) throw new Error('assessment_booking_url_invalid')
  const internal = audience === 'arup'
  const name = safeText(customer.full_name || customer.fullName || 'there')
  const company = safeText(customer.company || '')
  const report = assessmentSections(snapshot)
  const internalPanel = internal ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;table-layout:fixed;margin:20px 0;background:#142437;border-radius:12px;color:#fff"><tr><td style="padding:20px 22px;word-break:normal;overflow-wrap:break-word"><p style="margin:0 0 12px;color:#8ad7d1;font-size:12px;letter-spacing:1px;text-transform:uppercase">Internal lead intelligence</p><p style="margin:5px 0">Reference: ${safeText(assessmentId)}</p><p style="margin:5px 0">Name: ${name}</p><p style="margin:5px 0">Company: ${company}</p><p style="margin:5px 0">Work email: ${safeText(customer.work_email || customer.workEmail)}</p><p style="margin:5px 0">Country / currency: ${safeText(snapshot.inputs.countryName)} / ${safeText(snapshot.inputs.currency)}</p><p style="margin:5px 0">Annual net opportunity: ${safeText(money(snapshot.metrics.annual.net, snapshot.inputs))}</p><p style="margin:5px 0">Monthly net opportunity: ${safeText(money(snapshot.metrics.net, snapshot.inputs))}</p><p style="margin:5px 0">Potential ROI: ${number(snapshot.metrics.roi)}%</p><p style="margin:5px 0">Annual hours returned: ${number(snapshot.metrics.annual.hours)}</p><p style="margin:5px 0">Selected delay: ${number(snapshot.inputs.delay, 0)} months</p><p style="margin:5px 0">Received (UTC): ${safeText(receivedAt)}</p><p style="margin:12px 0 0"><a href="${ASSESSMENT_PORTAL_URL}" style="color:#8ad7d1;overflow-wrap:anywhere">Open the staff enquiries portal</a></p></td></tr></table>` : ''
  const greeting = internal ? `A new assessment was submitted by ${name} at ${company}.` : `Hello ${name},`
  const cta = internal ? '' : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;table-layout:fixed;margin:20px 0;background:#142437;border-radius:12px"><tr><td style="padding:22px;color:#fff;word-break:break-word"><h2 style="margin:0 0 8px;color:#fff;font-size:20px;overflow-wrap:anywhere">Experience the value. Before you commit.</h2><p style="margin:0 0 14px;color:#d1dbe3;line-height:1.55">Our finance and technology specialists can validate these opportunities in your business environment.</p><p style="margin:0 0 16px;color:#d1dbe3;font-size:13px;line-height:1.6">Complimentary 14-day proof of concept · Works alongside existing accounting systems · Built by Chartered Accountants and engineers · No obligation to proceed</p><table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="#20a5a0" style="border-radius:8px"><a href="${bookingUrl}" style="display:inline-block;padding:13px 20px;color:#fff;text-decoration:none;font-weight:700">Schedule your private consultation</a></td></tr></table><p style="margin:12px 0 0;color:#d1dbe3;font-size:12px">Button unavailable? <a href="${bookingUrl}" style="color:#8ad7d1;overflow-wrap:anywhere">Schedule your private consultation</a>.</p></td></tr></table>`
  const disclosure = (snapshot.disclaimers || []).map((item) => `<li style="margin:6px 0">${safeText(item)}</li>`).join('')
  const summary = !internal ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;table-layout:fixed;background:#eaf6f5;border-radius:12px"><tr><td style="padding:18px;word-break:break-word"><p style="margin:0 0 5px;color:#536171;font-size:13px;overflow-wrap:anywhere">Illustrative annual net opportunity · ${safeText(snapshot.inputs.countryName)} · ${safeText(snapshot.inputs.currency)}</p><p style="margin:0;color:#087f82;font-size:30px;font-weight:750">${safeText(money(snapshot.metrics.annual.net, snapshot.inputs))}</p><p style="margin:10px 0 0;color:#536171;font-size:13px">${safeText(money(snapshot.metrics.net, snapshot.inputs))} monthly · ${number(snapshot.metrics.annual.hours)} hours of capacity</p></td></tr></table>` : ''
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-ledgerline-template-version" content="${ASSESSMENT_HTML_TEMPLATE_VERSION}"><title>Quantum LedgerLine Opportunity Assessment</title><style>@media screen and (max-width:640px){.email-outer{padding:8px 0!important}.email-content{padding:16px!important}.email-header{padding:18px 16px!important}.email-h1{font-size:22px!important}}</style></head><body style="margin:0;padding:0;background:#edf1f4;font-family:Arial,Helvetica,sans-serif;color:#142437"><div style="display:none;max-height:0;overflow:hidden">A five-section, illustrative Quantum LedgerLine assessment.</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;table-layout:fixed;background:#edf1f4"><tr><td class="email-outer" align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;max-width:640px;table-layout:fixed"><tr><td class="email-header" style="padding:20px 22px;background:#142437;border-radius:14px 14px 0 0"><p style="margin:0;color:#8ad7d1;font-size:12px;letter-spacing:2px;font-weight:700">QUANTUM LEDGERLINE</p><h1 class="email-h1" style="margin:12px 0 5px;color:#fff;font-size:25px;line-height:1.25">Opportunity assessment</h1><p style="margin:0;color:#c8d5df;font-size:14px;overflow-wrap:anywhere">Intelligent finance. Empowered people. Measurable value.</p></td></tr><tr><td class="email-content" style="padding:22px;background:#f5f7f9;word-break:normal;overflow-wrap:break-word"><p style="margin:0 0 18px;font-size:16px;line-height:1.6;color:#27394b">${greeting}</p>${summary}${internalPanel}${report}${cta}<p style="margin:18px 0 8px;color:#24384e;font-weight:700">Method and assumptions</p>${table([row('Working hours per month', `${number(snapshot.assumptions.hoursPerMonth || 160, 0)} hours`), row('Working hours per day', `${number(snapshot.assumptions.hoursPerDay || 8, 0)} hours`), row('Monthly subscription assumption', money(snapshot.assumptions.subscription, snapshot.inputs)), row('Variable cost per invoice', money(snapshot.assumptions.variableCost, snapshot.inputs)), row('Indicative time-reduction scenario', `${number(snapshot.inputs.reduction, 0)}%`), row('Model version', snapshot.modelVersion || 'Legacy assessment snapshot')])}<p style="margin:12px 0 0;color:#536171;font-size:13px;line-height:1.6">These estimates are illustrative and require validation against your actual workflows and an agreed proof-of-concept scope. Productivity value is not guaranteed cash savings. Implementation costs are excluded. Outcomes depend on integration, implementation scope and operational adoption.</p><ul style="padding-left:20px;color:#536171;font-size:13px;line-height:1.55">${disclosure}</ul><p style="margin:22px 0 0;color:#536171;font-size:13px;line-height:1.6">Regards,<br><strong style="color:#142437">Quantum LedgerLine</strong><br>High Volt Analytics · <a href="https://www.quantumledgerline.com/" style="color:#087f82">quantumledgerline.com</a><br><a href="mailto:sales@highvolt.tech" style="color:#087f82">sales@highvolt.tech</a></p><p style="margin:12px 0 0;color:#718091;font-size:11px">Prepared in response to your Quantum LedgerLine calculator request. This request does not add you to a marketing mailing list.</p></td></tr><tr><td style="padding:16px 22px;background:#142437;border-radius:0 0 14px 14px;color:#c8d5df;font-size:11px;line-height:1.5">© High Volt Analytics · Quantum LedgerLine. Illustrative assessment only. Template ${ASSESSMENT_HTML_TEMPLATE_VERSION}.</td></tr></table></td></tr></table></body></html>`
}
