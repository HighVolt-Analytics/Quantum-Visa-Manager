import PDFDocument from 'pdfkit'
import { CALCULATOR_CONFIG } from './calculatorModel.js'

export const MAX_ASSESSMENT_PDF_BYTES = 1024 * 1024
export const ASSESSMENT_PDF_TEMPLATE_VERSION = 'ledgerline-assessment-v1'
export const ASSESSMENT_PDF_SECTIONS = Object.freeze([
  'Your business today',
  '01 Financial value',
  '02 Employee well-being & empowerment',
  '03 Finance excellence',
  '04 The cost of waiting',
  '05 Your path to finance excellence',
])

function money(value, currency, locale) {
  return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 0 }).format(Number(value) || 0)
}
function number(value, locale, digits = 1) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(Number(value) || 0)
}
function heading(doc, n, title) {
  doc.moveDown(0.6).font('Helvetica-Bold').fontSize(15).fillColor('#102c35').text(`${n} · ${title}`)
  doc.moveTo(48, doc.y + 5).lineTo(564, doc.y + 5).strokeColor('#2fd4b5').lineWidth(2).stroke().moveDown(0.5)
}
function row(doc, label, value, highlight = false) {
  const y = doc.y
  doc.font(highlight ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor(highlight ? '#12343a' : '#50636b')
  doc.text(label, 54, y, { width: 310 })
  doc.font('Helvetica-Bold').fillColor('#102c35').text(String(value), 365, y, { width: 195, align: 'right' })
  doc.moveDown(0.48)
}
function card(doc, x, y, width, label, value, accent = false) {
  doc.roundedRect(x, y, width, 62, 9).fill(accent ? '#e6f8f4' : '#f1f5f6')
  doc.font('Helvetica').fontSize(8).fillColor('#61747b').text(label, x + 10, y + 10, { width: width - 20 })
  doc.font('Helvetica-Bold').fontSize(13).fillColor('#102c35').text(value, x + 10, y + 28, { width: width - 20 })
}

/** Generate a deterministic branded PDF from the immutable calculated snapshot. */
export async function generateOpportunityAssessmentPdf({ customer, snapshot, assessmentId, now = new Date() }) {
  const country = CALCULATOR_CONFIG.countries[snapshot?.inputs?.country]
  if (!country || snapshot.modelVersion !== 'ledgerline-opportunity-v1' || (snapshot.reportTemplateVersion && snapshot.reportTemplateVersion !== ASSESSMENT_PDF_TEMPLATE_VERSION)) throw new Error('assessment_snapshot_unsupported')
  const started = process.hrtime.bigint()
  const beforeRss = process.memoryUsage().rss
  const doc = new PDFDocument({ size: 'A4', margins: { top: 46, bottom: 46, left: 48, right: 48 }, compress: false, info: { Title: `Quantum LedgerLine Opportunity Assessment - ${customer.company}`, Author: 'High Volt Analytics', Subject: 'Illustrative opportunity calculator assessment' } })
  const chunks = []
  let size = 0
  const pdfPromise = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_ASSESSMENT_PDF_BYTES) {
        doc.destroy(new Error('assessment_pdf_too_large'))
        return
      }
      chunks.push(chunk)
    })
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })
  let pageNumber = 1
  const footer = () => {
    const page = doc.page
    const cursorX = doc.x
    const cursorY = doc.y
    doc.save().font('Helvetica').fontSize(8).fillColor('#7a8a90')
      .text('Illustrative assessment · Quantum LedgerLine · Productivity value is not guaranteed cash savings', 48, page.height - 75, { width: 470, align: 'left' })
      .text(String(pageNumber), 530, page.height - 75, { width: 34, align: 'right' }).restore()
    doc.x = cursorX
    doc.y = cursorY
  }
  doc.on('pageAdded', () => { pageNumber++; footer() })
  footer()

  const { inputs, metrics, waiting, sensitivity, breakEven, disclaimers } = snapshot
  const loc = country.locale
  const date = new Intl.DateTimeFormat(loc, { dateStyle: 'long', timeZone: 'UTC' }).format(now)
  doc.rect(0, 0, doc.page.width, 9).fill('#2fd4b5')
  doc.font('Helvetica-Bold').fontSize(12).fillColor('#102c35').text('QUANTUM LEDGERLINE', 48, 30, { characterSpacing: 1.4 })
  doc.font('Helvetica').fontSize(9).fillColor('#61747b').text('PERSONALIZED OPPORTUNITY ASSESSMENT', 48, 50)
  doc.font('Helvetica-Bold').fontSize(23).fillColor('#102c35').text('Your business today', 48, 87)
  doc.font('Helvetica').fontSize(10).fillColor('#50636b').text(`${customer.fullName} · ${customer.company}\n${customer.workEmail}\nAssessment date: ${date} (UTC)\nReference: ${assessmentId}`, 48, 118, { lineGap: 3 })

  const summaryY = 194
  card(doc, 48, summaryY, 160, 'ANNUAL NET OPPORTUNITY', money(metrics.annual.net, inputs.currency, loc), true)
  card(doc, 217, summaryY, 160, 'MONTHLY NET OPPORTUNITY', money(metrics.net, inputs.currency, loc))
  card(doc, 386, summaryY, 160, 'POTENTIAL RETURN', `${number(metrics.roi, loc)}%`)
  doc.y = summaryY + 80
  row(doc, 'Country and currency', `${inputs.countryName} · ${inputs.currency}`)
  row(doc, 'Monthly invoices', number(inputs.invoices, loc, 0))
  row(doc, 'Minutes per invoice', number(inputs.minutes, loc, 1))
  row(doc, 'Monthly employee cost', money(inputs.cost, inputs.currency, loc))
  row(doc, 'Estimated processing time reduction', `${number(inputs.reduction, loc, 0)}% · ${snapshot.assumptions.scenarioLabel}`)
  row(doc, 'Monthly subscription assumption', money(snapshot.assumptions.subscription, inputs.currency, loc))
  row(doc, 'Variable cost per invoice assumption', money(snapshot.assumptions.variableCost, inputs.currency, loc))

  heading(doc, '01', 'Financial value')
  const chartY = doc.y + 4
  const chartMax = Math.max(metrics.annual.cur, metrics.annual.nw, 1)
  doc.font('Helvetica').fontSize(9).fillColor('#50636b').text(`Current annual processing cost  ${money(metrics.annual.cur, inputs.currency, loc)}`, 54, chartY)
  doc.roundedRect(54, chartY + 14, 490 * Math.max(0, Math.min(1, metrics.annual.cur / chartMax)), 7, 3).fill('#a8b9bf')
  doc.text(`Projected annual processing cost  ${money(metrics.annual.nw, inputs.currency, loc)}`, 54, chartY + 29)
  doc.roundedRect(54, chartY + 43, 490 * Math.max(0, Math.min(1, metrics.annual.nw / chartMax)), 7, 3).fill('#2fd4b5')
  doc.y = chartY + 60
  row(doc, 'Current annual processing cost', money(metrics.annual.cur, inputs.currency, loc))
  row(doc, 'Projected annual processing cost with LedgerLine', money(metrics.annual.nw, inputs.currency, loc))
  row(doc, 'Annual gross value of time returned', money(metrics.annual.gross, inputs.currency, loc))
  row(doc, 'Annual subscription and variable cost', money(metrics.annual.sub, inputs.currency, loc))
  row(doc, 'Annual net productivity value', money(metrics.annual.net, inputs.currency, loc), true)
  row(doc, 'Potential return on subscription', `${number(metrics.roi, loc)}%`)
  row(doc, 'Projected processing cost reduction', `${number(metrics.costReduction, loc)}%`)

  heading(doc, '02', 'Employee well-being & empowerment')
  row(doc, 'Hours returned to employees each year', `${number(metrics.annual.hours, loc)} hours`)
  row(doc, 'Working days for higher-value work', `${number(metrics.annual.days, loc)} days`)
  row(doc, 'Full-time equivalent capacity returned', number(metrics.fte, loc, 2))
  doc.font('Helvetica').fontSize(9.5).fillColor('#50636b').text('The model describes potential capacity for review, analysis and growth. It does not imply headcount reduction or guaranteed cash savings.', { width: 500 })

  heading(doc, '03', 'Finance excellence')
  const rows = [
    ['Payment excellence', 'Manual payment cycles', 'Faster, controlled payments'],
    ['Treasury excellence', 'Limited cash visibility', 'Proactive cash-flow projections'],
    ['Accounting excellence', 'Month-end backlog', 'Continuous accounting and faster closing'],
    ['Reporting excellence', 'Retrospective reporting', 'Up-to-date financial visibility'],
    ['Control excellence', 'Manual verification', 'Automated checks, approvals and audit trails'],
    ['Audit excellence', 'Manual document collection', 'Audit-ready financial records'],
  ]
  for (const [area, today, future] of rows) {
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#102c35').text(area)
    doc.font('Helvetica').fontSize(8.5).fillColor('#50636b').text(`Today: ${today}  →  With LedgerLine: ${future}`, { indent: 8 })
    doc.moveDown(0.35)
  }

  heading(doc, '04', 'The cost of waiting')
  row(doc, `Selected delay: ${inputs.delay} months`, money(waiting.find((item) => item.months === inputs.delay)?.netValueForgone || 0, inputs.currency, loc), true)
  row(doc, 'Illustrative productivity value forgone over selected delay', money(waiting.find((item) => item.months === inputs.delay)?.netValueForgone || 0, inputs.currency, loc))
  row(doc, 'Employee hours forgone over selected delay', `${number(waiting.find((item) => item.months === inputs.delay)?.hoursForgone || 0, loc)} hours`)
  row(doc, 'Calculation', 'Monthly net value floored at zero × months of delay')
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#102c35').text('Other delay periods')
  for (const item of waiting) row(doc, `${item.months} month${item.months === 1 ? '' : 's'}`, `${money(item.netValueForgone, inputs.currency, loc)} · ${number(item.hoursForgone, loc)} hours`)

  heading(doc, '05', 'Your path to finance excellence')
  for (const [n, title, text] of [
    ['01', 'Discover', 'Agree your business priorities and success criteria.'],
    ['02', 'Prove', 'Run a complimentary 14-day proof of concept within an approved scope.'],
    ['03', 'Transform', 'Review actual results and proceed if the business case is proven.'],
  ]) {
    doc.roundedRect(54, doc.y + 2, 28, 28, 7).fill('#e6f8f4')
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#147d6d').text(n, 60, doc.y + 11)
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#102c35').text(title, 92, doc.y + 1)
    doc.font('Helvetica').fontSize(9).fillColor('#50636b').text(text, 92, doc.y + 15, { width: 460 })
    doc.moveDown(2.2)
  }

  heading(doc, 'A', 'Opportunity model and assumptions')
  row(doc, 'Current hours/month', `${number(metrics.hours, loc)} hours`)
  row(doc, 'Hourly employee cost assumption', money(metrics.hourly, inputs.currency, loc))
  row(doc, 'Current processing cost/month', money(metrics.curCost, inputs.currency, loc))
  row(doc, 'Hours saved/month', `${number(metrics.saved, loc)} hours`)
  row(doc, 'Gross value/month', money(metrics.gross, inputs.currency, loc))
  row(doc, 'LedgerLine cost/month', money(metrics.subscription, inputs.currency, loc))
  row(doc, 'Net value/month', money(metrics.net, inputs.currency, loc))
  row(doc, 'Break-even volume at selected reduction', breakEven.find((item) => item.reduction === inputs.reduction)?.invoices == null ? 'Not reached in supported model range' : `${number(breakEven.find((item) => item.reduction === inputs.reduction).invoices, loc, 0)} invoices/month`)
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#102c35').text('Annual sensitivity at selected volume')
  for (const item of snapshot.sensitivity.filter((entry) => entry.invoices === inputs.invoices)) {
    row(doc, 'Net annual value at 30%, 40%, 50%, 60%, 70%, 80% reduction', item.annualNet.map((result) => money(result.value, inputs.currency, loc)).join(' · '))
  }
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#102c35').text('Sensitivity model (annual net value)')
  for (const item of sensitivity) {
    const values = item.annualNet.map((result) => `${result.reduction}% ${money(result.value, inputs.currency, loc)}`).join(' · ')
    row(doc, `${number(item.invoices, loc, 0)} invoices/month`, values)
  }
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#102c35').text('Break-even volume by time-reduction scenario')
  row(doc, '30%, 40%, 50%, 60%, 70%, 80%', breakEven.map((item) => `${item.reduction}%: ${item.invoices == null ? '—' : number(item.invoices, loc, 0)}`).join(' · '))
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#102c35').text('Disclaimers')
  for (const line of disclaimers) doc.font('Helvetica').fontSize(8.5).fillColor('#50636b').text(`• ${line}`, { width: 500, indent: 8, hanging: 3 }).moveDown(0.3)
  doc.font('Helvetica').fontSize(8).fillColor('#61747b').text('Assessment estimates require validation with your actual workflows and agreed proof-of-concept scope. Contact sales@highvolt.tech · quantumledgerline.com', { width: 500 })
  doc.end()
  const buffer = await pdfPromise
  const durationMs = Number(process.hrtime.bigint() - started) / 1e6
  return { buffer, durationMs, rssDeltaBytes: Math.max(0, process.memoryUsage().rss - beforeRss), bytes: buffer.length, pageCount: pageNumber, sections: ASSESSMENT_PDF_SECTIONS }
}
