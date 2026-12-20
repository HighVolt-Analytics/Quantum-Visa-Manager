import { mkdir, writeFile } from 'node:fs/promises'
import { calculateOpportunity } from '../src/lib/v2/calculatorModel.js'
import { renderOpportunityAssessmentEmail } from '../src/lib/v2/opportunityAssessmentEmail.js'
import { ASSESSMENT_PDF_TEMPLATE_VERSION } from '../src/lib/v2/opportunityAssessmentPdf.js'

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const snapshot = { ...calculateOpportunity({ country: 'AU', currency: 'AUD', invoices: 1200, minutes: 8, cost: 4800, reduction: 80, delay: 6 }), reportTemplateVersion: ASSESSMENT_PDF_TEMPLATE_VERSION }
const customer = { full_name: 'Morgan Example', company: 'Northstar Synthetic Pty Ltd', work_email: 'morgan@example.test' }
const folder = new URL('../artifacts/ledgerline-html-assessment/', import.meta.url)
await mkdir(folder, { recursive: true })
await writeFile(new URL('customer-assessment.html', folder), renderOpportunityAssessmentEmail({ audience: 'customer', customer, snapshot, assessmentId: id, receivedAt: '2026-12-20T09:30:00Z' }), 'utf8')
await writeFile(new URL('arup-assessment.html', folder), renderOpportunityAssessmentEmail({ audience: 'arup', customer, snapshot, assessmentId: id, receivedAt: '2026-12-20T09:30:00Z' }), 'utf8')
process.stdout.write(`Wrote two synthetic previews to ${folder.pathname}\n`)
