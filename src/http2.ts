import http2, { type ClientHttp2Session, type ClientHttp2Stream, type IncomingHttpHeaders } from "node:http2"

export const MAX_RESPONSE = 8 * 1024 * 1024
export type Reply = { headers: IncomingHttpHeaders; body: Buffer }
type Connection = { origin: string; session: ClientHttp2Session; active: number; idle?: NodeJS.Timeout }
export type Post = (
  url: string,
  headers: Record<string, string>,
  body: string,
  signal?: AbortSignal,
  options?: { fresh?: boolean },
) => Promise<Reply>

export function createH2Post(idleMs = 10 * 60_000): Post {
  let current: Connection | undefined

  function retire(connection: Connection) {
    if (current === connection) current = undefined
    clearTimeout(connection.idle)
    if (connection.active === 0 && !connection.session.destroyed) connection.session.destroy()
  }

  function acquire(origin: string, fresh: boolean) {
    if (
      current &&
      (fresh || current.origin !== origin || current.session.closed || current.session.destroyed)
    ) {
      retire(current)
    }
    if (!current) {
      const session = http2.connect(origin)
      const connection: Connection = { origin, session, active: 0 }
      current = connection
      session.on("goaway", () => retire(connection))
      session.on("error", () => session.destroy())
      session.once("close", () => retire(connection))
    }
    clearTimeout(current.idle)
    current.active++
    return current
  }

  function release(connection: Connection) {
    if (--connection.active !== 0) return
    if (current !== connection || connection.session.closed || connection.session.destroyed) {
      retire(connection)
    } else {
      connection.idle = setTimeout(() => retire(connection), idleMs)
      connection.idle.unref()
    }
  }

  // fresh opens a new connection and makes it the shared one, so a request stuck on an unresponsive
  // connection does not hold up the backup sent to replace it.
  return function h2post(url, headers, body, signal, { fresh = false } = {}) {
    return new Promise((resolve, reject) => {
      const target = new URL(url)
      const chunks: Buffer[] = []
      let bytes = 0,
        done = false
      let response: IncomingHttpHeaders | undefined
      let connection: Connection | undefined
      let req: ClientHttp2Stream | undefined
      const finish = (error?: unknown) => {
        if (done) return
        done = true
        signal?.removeEventListener("abort", abort)
        if (error) req?.close(http2.constants.NGHTTP2_CANCEL)
        if (connection) release(connection)
        if (error || !response) reject(error ?? new Error("Warp closed the HTTP/2 stream"))
        else resolve({ headers: response, body: Buffer.concat(chunks, bytes) })
      }
      const failed = () => finish(new Error("Warp's HTTP/2 connection closed unexpectedly"))
      const abort = () => finish(signal?.reason ?? new DOMException("Aborted", "AbortError"))
      if (signal?.aborted) return abort()
      signal?.addEventListener("abort", abort, { once: true })
      try {
        connection = acquire(target.origin, fresh)
        req = connection.session.request({
          ":method": "POST",
          ":path": target.pathname + target.search,
          ...headers,
        })
        req.on("response", (value) => {
          response = value
        })
        req.on("error", failed)
        req.on("aborted", failed)
        req.on("close", failed)
        req.on("data", (chunk: Buffer) => {
          if (done || chunk.length === 0) return
          bytes += chunk.length
          if (bytes > MAX_RESPONSE) return finish(new Error("Warp response exceeded its size limit"))
          chunks.push(chunk)
        })
        req.on("end", () => finish())
        req.end(body)
      } catch (error) {
        finish(error)
      }
    })
  }
}
