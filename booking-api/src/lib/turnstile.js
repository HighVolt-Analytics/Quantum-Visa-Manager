const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
export const TURNSTILE_ERROR_CODES = new Set([
  'missing-input-secret',
  'invalid-input-secret',
  'missing-input-response',
  'invalid-input-response',
  'bad-request',
  'timeout-or-duplicate',
  'internal-error',
])
export const TURNSTILE_ACTION_NAMES = new Set(['book_demo', 'opportunity_assessment'])

function actionName(value) {
  if (typeof value !== 'string' || !value) return 'missing'
  return TURNSTILE_ACTION_NAMES.has(value) ? value : 'unknown'
}

function diagnostics(data, expectedHostnames, expectedAction) {
  const hostnames = Array.isArray(expectedHostnames) ? expectedHostnames : []
  const errorCodes = Array.isArray(data?.['error-codes'])
    ? data['error-codes'].filter((code) => typeof code === 'string' && TURNSTILE_ERROR_CODES.has(code))
    : []
  return {
    errorCodes: [...new Set(errorCodes)],
    hostnameMatched: data && hostnames.length ? hostnames.includes(data.hostname) : 'unknown',
    actionMatched: data && expectedAction ? data.action === expectedAction : 'unknown',
    expectedAction: actionName(expectedAction),
    receivedAction: actionName(data?.action),
  }
}

const failure = (reason, data, expectedHostnames, expectedAction) => ({
  ok: false,
  reason,
  diagnostics: diagnostics(data, expectedHostnames, expectedAction),
})

/**
 * Server-side Cloudflare Turnstile check. Fails closed: any network or service
 * problem returns `unavailable`, which callers must treat as a refusal.
 */
export async function verifyTurnstile({
  token,
  remoteIp,
  idempotencyKey,
  secret,
  expectedHostnames = [],
  expectedAction = '',
  expectedActions,
  fetchImpl = fetch,
  timeoutMs = 5000,
}) {
  if (!token) return failure('missing', null, expectedHostnames, expectedAction)
  if (!secret) return failure('unavailable', null, expectedHostnames, expectedAction)
  const form = new URLSearchParams({ secret, response: token })
  if (idempotencyKey) form.set('idempotency_key', idempotencyKey)
  if (remoteIp && remoteIp !== 'unknown') form.set('remoteip', remoteIp)

  let res
  try {
    res = await fetchImpl(SITEVERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) })
  } catch {
    return failure('unavailable', null, expectedHostnames, expectedAction)
  }
  if (!res.ok) return failure('unavailable', null, expectedHostnames, expectedAction)

  let data
  try {
    data = await res.json()
  } catch {
    return failure('unavailable', null, expectedHostnames, expectedAction)
  }
  if (data.success !== true) return failure('rejected', data, expectedHostnames, expectedAction)
  if (expectedHostnames.length && !expectedHostnames.includes(data.hostname)) return failure('hostname', data, expectedHostnames, expectedAction)
  const acceptedActions = Array.isArray(expectedActions)
    ? expectedActions.filter((action) => typeof action === 'string' && TURNSTILE_ACTION_NAMES.has(action))
    : []
  if (acceptedActions.length ? !acceptedActions.includes(data.action) : expectedAction && data.action !== expectedAction) {
    return failure('action', data, expectedHostnames, expectedAction)
  }
  return { ok: true }
}
