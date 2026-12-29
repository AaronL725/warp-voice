import type { Reply } from "./http2.ts"

export function hedgeDelay(seconds: number, env: Record<string, string | undefined> = process.env) {
  if (/^(off|0|false)$/i.test(env.WARP_VOICE_HEDGE?.trim() ?? "")) return Infinity
  return 2500 + 60 * seconds
}

type Send = (signal: AbortSignal, fresh: boolean) => Promise<Reply>

// Race only on slow requests, transport failures and 5xx. A 4xx is final.
export async function hedged(send: Send, delay: number, signal: AbortSignal): Promise<Reply> {
  signal.throwIfAborted()
  if (delay === Infinity) return send(signal, false)
  const stop = new AbortController()
  const attempt = AbortSignal.any([signal, stop.signal])
  const backup = Promise.withResolvers<void>()
  const timer = setTimeout(backup.resolve, delay)
  let failure: Reply | undefined
  async function request(fresh: boolean) {
    attempt.throwIfAborted()
    const reply = await send(attempt, fresh)
    if (Number(reply.headers[":status"]) < 500) return reply
    failure = reply
    throw new Error("Warp server error")
  }
  try {
    const primary = request(false)
    primary.catch(backup.resolve)
    return await Promise.any([primary, backup.promise.then(() => request(true))])
  } catch (error) {
    signal.throwIfAborted()
    if (failure) return failure
    throw error instanceof AggregateError ? error.errors[0] : error
  } finally {
    clearTimeout(timer)
    stop.abort()
  }
}
