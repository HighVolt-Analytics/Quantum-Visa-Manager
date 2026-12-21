import { QueueClient } from '@azure/storage-queue'

export const LEDGERLINE_ENQUIRY_QUEUE = 'ledgerline-enquiry-notifications'

let cachedClient

export function createLedgerlineQueueSender({ accountName, credential, client = null, queueUrl = null, clientOptions = {} }) {
  if (!/^[a-z0-9]{3,24}$/.test(String(accountName || '')) || !credential) {
    const error = new Error('enquiry_queue_unconfigured')
    error.code = 'enquiry_queue_unconfigured'
    throw error
  }
  const queue = client || new QueueClient(
    queueUrl || `https://${accountName}.queue.core.windows.net/${LEDGERLINE_ENQUIRY_QUEUE}`,
    credential,
    clientOptions,
  )
  let initialized = null
  return async (payload) => {
    if (!initialized) initialized = queue.createIfNotExists({ abortSignal: AbortSignal.timeout(1800) })
    try {
      await initialized
    } catch (error) {
      initialized = null
      throw error
    }
    // Azure Functions queue triggers decode Base64 by default. The Azure Queue
    // SDK sends message text verbatim, so encode the JSON explicitly on the wire.
    const body = typeof payload === 'string' ? { enquiryId: payload } : payload
    const message = Buffer.from(JSON.stringify(body), 'utf8').toString('base64')
    await queue.sendMessage(message, { abortSignal: AbortSignal.timeout(1800) })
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

/** Enqueue only notification routing and row-id metadata; personal details remain in SQL. */
export async function enqueueLedgerlineNotification({ accountName, credential }, payload) {
  const entry = getClient(accountName, credential)
  return entry.enqueue(payload)
}
