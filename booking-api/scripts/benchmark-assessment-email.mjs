import { performance } from 'node:perf_hooks'
import { calculateOpportunity } from '../src/lib/v2/calculatorModel.js'
import { renderOpportunityAssessmentEmail } from '../src/lib/v2/opportunityAssessmentEmail.js'
import { ASSESSMENT_PDF_TEMPLATE_VERSION } from '../src/lib/v2/opportunityAssessmentPdf.js'

const snapshot = { ...calculateOpportunity({ country: 'AU', currency: 'AUD', invoices: 1200, minutes: 8, cost: 4800, reduction: 80, delay: 6 }), reportTemplateVersion: ASSESSMENT_PDF_TEMPLATE_VERSION }
const customer = { full_name: 'Morgan Example', company: 'Northstar Synthetic Pty Ltd', work_email: 'morgan@example.test' }
const iterations = 1000
const before = process.memoryUsage().rss
const durations = []
let bytes = 0
let graphBytes = 0
for (let index = 0; index < iterations; index++) {
  const started = performance.now()
  const html = renderOpportunityAssessmentEmail({ audience: index % 2 ? 'arup' : 'customer', customer, snapshot, assessmentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', receivedAt: '2026-12-20T09:30:00Z' })
  durations.push(performance.now() - started)
  bytes = Math.max(bytes, Buffer.byteLength(html))
  graphBytes = Math.max(graphBytes, Buffer.byteLength(JSON.stringify({ message: { body: { contentType: 'HTML', content: html } } })))
}
durations.sort((a, b) => a - b)
const result = {
  iterations,
  medianRenderMs: Number(durations[Math.floor(iterations * 0.5)].toFixed(3)),
  p95RenderMs: Number(durations[Math.floor(iterations * 0.95)].toFixed(3)),
  maxRenderMs: Number(durations.at(-1).toFixed(3)),
  largestHtmlBytes: bytes,
  graphJsonBytes: graphBytes,
  processRssDeltaBytes: Math.max(0, process.memoryUsage().rss - before),
}
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
