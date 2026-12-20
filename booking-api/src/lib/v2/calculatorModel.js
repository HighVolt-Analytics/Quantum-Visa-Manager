export const ASSESSMENT_MODEL_VERSION = 'ledgerline-opportunity-v1'

export const CALCULATOR_CONFIG = Object.freeze({
  hoursPerMonth: 160,
  hoursPerDay: 8,
  invoiceMax: 20000,
  reduction: { label: 'Ambitious', percent: 80 },
  countries: {
    AU: { name: 'Australia', currency: 'AUD', symbol: 'A$', locale: 'en-AU', employeeCost: 4800, subscription: 500, variableCost: 0.25 },
    US: { name: 'United States', currency: 'USD', symbol: 'US$', locale: 'en-US', employeeCost: 6000, subscription: 400, variableCost: 20 },
    SG: { name: 'Singapore', currency: 'SGD', symbol: 'S$', locale: 'en-SG', employeeCost: 5500, subscription: 500, variableCost: 20 },
    IN: { name: 'India', currency: 'INR', symbol: '₹', locale: 'en-IN', employeeCost: 30000, subscription: 10000, variableCost: 20 },
  },
})

const finiteIn = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max

export function validateCalculatorInputs(input) {
  const country = String(input?.country || '').toUpperCase()
  const config = CALCULATOR_CONFIG.countries[country]
  const fields = []
  if (!config) fields.push('country')
  if (!finiteIn(input?.invoices, 0, CALCULATOR_CONFIG.invoiceMax)) fields.push('invoices')
  if (!finiteIn(input?.minutes, 0, 240)) fields.push('minutes')
  if (!finiteIn(input?.cost, 0, country === 'IN' ? 10000000 : 1000000)) fields.push('cost')
  if (!finiteIn(input?.reduction, 0, 100)) fields.push('reduction')
  if (![1, 3, 6, 12].includes(input?.delay)) fields.push('delay')
  if (config && input?.currency !== config.currency) fields.push('currency')
  return { ok: fields.length === 0, fields, country, config }
}

export function calculateOpportunity(input) {
  const checked = validateCalculatorInputs(input)
  if (!checked.ok) {
    const error = new Error('calculator_input_invalid')
    error.fields = checked.fields
    throw error
  }
  const { config: c } = checked
  const { invoices, minutes, cost, reduction, delay } = input
  const hours = invoices * minutes / 60
  const hourly = cost / CALCULATOR_CONFIG.hoursPerMonth
  const curCost = hours * hourly
  const saved = hours * reduction / 100
  const gross = saved * hourly
  const subscription = c.subscription + c.variableCost * invoices
  const net = gross - subscription
  const newCost = curCost - gross + subscription
  const roi = subscription > 0 ? net / subscription * 100 : 0
  const annualHours = saved * 12
  const annual = {
    cur: curCost * 12, nw: newCost * 12, gross: gross * 12,
    sub: subscription * 12, net: net * 12, hours: annualHours,
    days: annualHours / CALCULATOR_CONFIG.hoursPerDay,
  }
  const calcAt = (volume, reductionPct) => {
    const h = volume * minutes / 60
    return (h * reductionPct / 100 * hourly - (c.subscription + c.variableCost * volume)) * 12
  }
  const sensitivityVolumes = [50, 100, 250, 500, 1000, 2000, 5000, 10000, 20000]
  if (invoices > 0 && !sensitivityVolumes.includes(invoices)) sensitivityVolumes.push(invoices)
  sensitivityVolumes.sort((a, b) => a - b)
  const breakEven = [30, 40, 50, 60, 70, 80].map((reductionPct) => {
    const perInvoice = minutes / 60 * reductionPct / 100 * hourly - c.variableCost
    if (perInvoice <= 0 || minutes <= 0) return { reduction: reductionPct, invoices: null }
    let volume = Math.max(1, Math.ceil(c.subscription / perInvoice))
    while (volume > 1 && calcAt(volume - 1, reductionPct) >= 0) volume--
    while (calcAt(volume, reductionPct) < 0 && volume < CALCULATOR_CONFIG.invoiceMax) volume++
    return { reduction: reductionPct, invoices: volume <= CALCULATOR_CONFIG.invoiceMax ? volume : null }
  })
  const scenario = { label: CALCULATOR_CONFIG.reduction.label, percent: reduction }
  return {
    modelVersion: ASSESSMENT_MODEL_VERSION,
    inputs: { country: checked.country, currency: c.currency, countryName: c.name, invoices, minutes, cost, reduction, delay },
    assumptions: { hoursPerMonth: 160, hoursPerDay: 8, subscription: c.subscription, variableCost: c.variableCost, scenarioLabel: scenario.label, illustrative: true },
    metrics: {
      hours, hourly, curCost, saved, gross, baseSubscription: c.subscription,
      variable: c.variableCost * invoices, subscription, net, newCost, roi,
      fte: saved / CALCULATOR_CONFIG.hoursPerMonth,
      costReduction: curCost > 0 ? (curCost - newCost) / curCost * 100 : 0,
      annual,
    },
    waiting: [1, 3, 6, 12].map((months) => ({ months, netValueForgone: Math.max(net, 0) * months, hoursForgone: saved * months, daysForgone: saved * months / 8 })),
    sensitivity: sensitivityVolumes.map((volume) => ({ invoices: volume, annualNet: Object.freeze([30, 40, 50, 60, 70, 80].map((reductionPct) => ({ reduction: reductionPct, value: calcAt(volume, reductionPct) }))) })),
    breakEven,
    disclaimers: [
      'Illustrative assessment. Subscription pricing and time-reduction scenarios are indicative and require validation.',
      'Productivity value is not guaranteed cash savings. Implementation costs are excluded.',
      'Finance excellence and employee well-being benefits depend on integration, implementation scope and employee feedback.',
    ],
  }
}
