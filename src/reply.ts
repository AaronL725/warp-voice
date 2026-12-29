import type { Session } from "./auth.ts"
import { problem } from "./form.ts"
import type { Reply } from "./http2.ts"
import { object } from "./json.ts"
import { plainText } from "./text.ts"

function errorMessage(reply: Reply) {
  const text = reply.body.subarray(0, 64 * 1024).toString()
  try {
    const data = object(JSON.parse(text))
    const message = object(data.error).message ?? data.error ?? data.message
    if (typeof message === "string" && message.trim()) return message
  } catch {
    if (String(reply.headers["content-type"]).startsWith("text/plain")) return text
  }
  return `Warp Voice answered ${reply.headers[":status"]}`
}

export function result(reply: Reply, session: Session) {
  const status = Number(reply.headers[":status"])
  if (!Number.isInteger(status) || status < 200 || status > 599 || (status >= 300 && status < 400))
    return problem(502, "Unexpected Warp status")
  const headers = new Headers({ "cache-control": "no-store", "content-type": "application/json" })
  for (const key of ["retry-after", "x-warp-error-code"]) {
    const value = reply.headers[key]
    if (typeof value === "string") headers.set(key, value)
  }
  const encoding = reply.headers["content-encoding"]
  if (status >= 400) {
    let message = encoding && encoding !== "identity" ? `Warp Voice answered ${status}` : errorMessage(reply)
    for (const secret of [session.access, session.refresh])
      if (secret) message = message.replaceAll(secret, "[redacted]")
    if (status === 429 && headers.get("x-warp-error-code") === "OUT_OF_CREDITS")
      message = `OUT_OF_CREDITS: ${message}`
    return Response.json({ error: { message } }, { status, headers })
  }
  if (status === 204 || status === 205 || (encoding && encoding !== "identity"))
    return problem(502, "Unexpected Warp response")
  const raw = reply.body.toString()
  const data = object(JSON.parse(raw))
  if (typeof data.text !== "string") return problem(502, "Warp returned no transcription field")
  const text = process.env.WARP_VOICE_HTML?.trim().toLowerCase() === "keep" ? data.text : plainText(data.text)
  return {
    text,
    response: () =>
      new Response(text === data.text ? raw : JSON.stringify({ ...data, text }), { status, headers }),
  }
}
