/**
 * The two HTTP helpers both halves of the browser surface need.
 *
 * Shared rather than duplicated because the update routes outlive the plugin
 * instance that registered them: the coordinator owns those routes, and it
 * cannot import anything from the module the update is about to replace.
 */

/**
 * Read a request body as JSON.
 * @param req - the HTTP request.
 * @param limit - largest body accepted, in bytes.
 * @returns the parsed body, or an empty object for an empty body.
 */
export async function readJsonBody(req, limit = 256 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('request body too large')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  // A route always reads named fields, so an array or a literal is not a body it
  // can use; normalizing here keeps every caller from repeating the check.
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
}

/**
 * Send one JSON answer.
 *
 * `no-store` matters on every route: the page polls the update state while an
 * install runs, and an intermediary that cached one of those answers would
 * freeze the progress line at a step that already finished.
 * @param res - the HTTP response.
 * @param status - HTTP status code.
 * @param payload - value to serialize.
 */
export function reply(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}
