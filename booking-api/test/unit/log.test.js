import assert from 'node:assert/strict'
import test from 'node:test'
import { createLogger } from '../../src/lib/log.js'

test('safe logger records the template version and drops sensitive content', () => {
  const records = []
  const logger = createLogger({ log: (message) => records.push(message), warn: (message) => records.push(message), error: (message) => records.push(message) })
  logger.info('v2_opportunity_assessment_stage', {
    templateVersion: 'ledgerline-executive-html-v2',
    customer: 'private customer', email: 'private@example.test', snapshot: '{"net":123}', token: 'secret-token',
  })
  assert.equal(records.length, 1)
  assert.match(records[0], /templateVersion=ledgerline-executive-html-v2/)
  for (const sensitive of ['private customer', 'private@example.test', '123', 'secret-token']) assert.equal(records[0].includes(sensitive), false)
})
