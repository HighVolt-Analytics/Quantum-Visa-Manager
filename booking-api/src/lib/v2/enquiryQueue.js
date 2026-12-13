import { QueueClient } from '@azure/storage-queue'

export const LEDGERLINE_ENQUIRY_QUEUE = 'ledgerline-enquiry-notifications'

let cachedClient

export function createLedgerlineQueueSender({ accountName, credential, client = null }) {
  if (!/^[a-z0-9]{3,24}$/.test(String(accountName || '')) || !credential) {
    const error = new Error('enquiry_queue_unconfigured')
    error.code = 'enquiry_queue_unconfigured'
    throw error
  }
  const queue = client || new QueueClient(`https://${accountName}.queue.core.windows.net`, LEDGERLINE_ENQUIRY_QUEUE, credential)
  let initialized = null
  return async (enquiryId) => {
    if (!initialized) initialized = queue.createIfNotExists({ abortSignal: AbortSignal.timeout(1800) })
    try {
      await initialized
    } catch (error) {
      initialized = null
      throw error
    }
    await queue.sendMessage(JSON.stringify({ enquiryId }), { abortSignal: AbortSignal.timeout(1800) })
  }
}

function getClient(accountName, credential) {
  if (!/^[a-z0-9]{3,24}$/.test(String(accountName || '')) || !credential) {
    const error = new Error('enquiry_queue_unconfigured')
    error.code = 'enquiry_queue_unconfigured'
    throw error
  }
  const key = `${accountName}:${credential.constructor?.name || 'credential'}`
  if (cachedClient?.key !== key || cachedClient.credential !== credential) {
    cachedClient = {
      key,
      credential,
      enqueue: createLedgerlineQueueSender({ accountName, credential }),
    }
  }
  return cachedClient
}

/** Enqueue only the SQL row id; enquiry details remain in the existing SQL database. */
export async function enqueueLedgerlineNotification({ accountName, credential }, enquiryId) {
  const entry = getClient(accountName, credential)
  return entry.enqueue(enquiryId)
}
