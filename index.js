/**
 * dsh-corner-sysmon — host half.
 *
 * Registers one authenticated Connection RPC used by the bottom status-bar
 * widget: POST /api/dsh-corner-sysmon/snapshot -> { ok, value: snapshot }.
 * Sampling is on demand, read-only, and uses /proc plus sysfs on Linux with
 * an os-module fallback on other platforms.
 */
import { createCollector } from './lib/sysinfo.js'

export const name = 'dsh-corner-sysmon'

const NAMESPACE = 'dsh-corner-sysmon'

/** One buffered Fetch handler speaking the Connection RPC JSON envelope. */
function createRpcFetchHandler(endpoint, handle) {
  const expectedMethod = `${NAMESPACE}/${endpoint}`
  return async (request) => {
    const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
    if (mediaType !== 'application/json') {
      return new Response('content type must be application/json', { status: 415 })
    }
    let body
    try {
      body = await request.json()
    } catch {
      return new Response('body is not JSON', { status: 400 })
    }
    const rpcId = typeof body?.rpcId === 'string' ? body.rpcId : 'invalid-request'
    if (body?.type !== 'client-request' || typeof body.rpcId !== 'string' || body.method !== expectedMethod) {
      return Response.json({
        type: 'server-response',
        rpcId,
        result: {
          ok: false,
          error: {
            code: 'gateway/bad-request',
            message: `invalid client-request for ${JSON.stringify(expectedMethod)}`,
            details: {},
          },
        },
      })
    }
    try {
      const result = await handle(body.payload)
      return Response.json({ type: 'server-response', rpcId, result })
    } catch (error) {
      return new Response(`handler failure: ${error instanceof Error ? error.message : String(error)}`, { status: 500 })
    }
  }
}

export function apply(ctx) {
  const collector = createCollector()

  ctx.inject(['connection'], (subCtx) => {
    const connection = subCtx.connection ?? subCtx.get?.('connection')
    if (!connection?.fetch?.register) {
      console.error('[dsh-corner-sysmon] connection.fetch.register is unavailable')
      return undefined
    }
    const dispose = connection.fetch.register({
      path: `/api/${NAMESPACE}/snapshot`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: createRpcFetchHandler('snapshot', async () => {
        try {
          const value = await collector.snapshot()
          return { ok: true, value }
        } catch (error) {
          return {
            ok: false,
            error: {
              code: 'snapshot-failed',
              message: error instanceof Error ? error.message : String(error),
              details: {},
            },
          }
        }
      }),
    })
    return () => {
      try {
        const result = dispose?.()
        if (result && typeof result.catch === 'function') result.catch(() => {})
      } catch {
        // Route teardown is best-effort while the host is shutting down.
      }
    }
  })
}
