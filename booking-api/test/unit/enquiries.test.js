import test from 'node:test'
import assert from 'node:assert/strict'
import { EnquiriesStore } from '../../src/lib/v2/enquiriesStore.js'

test('Ledgerline enquiry repository uses parameterized statements against the existing table', async () => {
  const calls = []
  const store = new EnquiriesStore({ query: async (batch) => { calls.push(batch.statements[0]); return { rows: [], rowsAffected: [1] } } })
  await store.byKey('retry-key')
  await store.insert({ site: 'ledgerline', source: 'homepage_popup', fullName: 'Ada', workEmail: 'ada@example.test', company: 'Example', phoneNumber: null, assignedTo: 'arup@highvolt.tech', idempotencyKey: 'retry-key' })
  await store.setStatus('enquiry-id', 'contacted')
  await store.claimEmail('enquiry-id')
  await store.setEmail('enquiry-id', 'sent')
  assert.ok(calls.every(({ sql }) => /dbo\.enquiries/.test(sql)))
  assert.ok(calls.every(({ sql }) => !/^\s*(CREATE|ALTER|DROP|TRUNCATE)\b/i.test(sql)))
  assert.equal(calls[0].params.key, 'retry-key')
  assert.equal(calls[1].params.assignedTo, 'arup@highvolt.tech')
  assert.match(calls[1].sql, /OUTPUT INSERTED\.\*/)
  assert.match(calls[2].sql, /enquiry_status = @status/)
  assert.match(calls[3].sql, /email_attempts < 3/)
  assert.equal(calls[4].params.status, 'sent')
})
