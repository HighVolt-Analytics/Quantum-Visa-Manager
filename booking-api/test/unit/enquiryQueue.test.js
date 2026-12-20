import assert from 'node:assert/strict'
import test from 'node:test'
import { createLedgerlineQueueSender, LEDGERLINE_ENQUIRY_QUEUE } from '../../src/lib/v2/enquiryQueue.js'

test('notification queue sends only the enquiry id and creates the queue once', async () => {
  const calls = []
  const client = {
    async createIfNotExists() { calls.push('create') },
    async sendMessage(message) { calls.push(JSON.parse(Buffer.from(message, 'base64').toString('utf8'))) },
  }
  const enqueue = createLedgerlineQueueSender({ accountName: 'sthvbookv2prodaue', credential: {}, client })
  await enqueue('8d41c4ad-239f-4e7d-9aa4-70abe7891297')
  await enqueue('0c7f55dc-7c28-4987-b32e-7fab2e91048d')
  assert.equal(LEDGERLINE_ENQUIRY_QUEUE, 'ledgerline-enquiry-notifications')
  assert.deepEqual(calls, [
    'create',
    { enquiryId: '8d41c4ad-239f-4e7d-9aa4-70abe7891297' },
    { enquiryId: '0c7f55dc-7c28-4987-b32e-7fab2e91048d' },
  ])
})

test('existing queue encodes typed versioned calculator messages without changing enquiry payloads', async () => {
  const messages = []
  const client = { async createIfNotExists() {}, async sendMessage(encoded) { messages.push(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))) } }
  const enqueue = createLedgerlineQueueSender({ accountName: 'sthvbookv2prodaue', credential: {}, client })
  await enqueue({ type: 'opportunity_assessment', version: 1, assessmentId: '11111111-1111-4111-8111-111111111111' })
  assert.deepEqual(messages, [{ type: 'opportunity_assessment', version: 1, assessmentId: '11111111-1111-4111-8111-111111111111' }])
})

test('queue sender rejects malformed account names and missing credentials', () => {
  assert.throws(() => createLedgerlineQueueSender({ accountName: '../bad', credential: {} }), /enquiry_queue_unconfigured/)
  assert.throws(() => createLedgerlineQueueSender({ accountName: 'sthvbookv2prodaue' }), /enquiry_queue_unconfigured/)
})
