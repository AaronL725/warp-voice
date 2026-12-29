import { splitWav } from "./audio.ts"
export const MAX_WAV = 32 * 1024 * 1024
const MAX_FORM = MAX_WAV + 1024 * 1024

export function problem(status: number, message: string) {
  return Response.json({ error: { message } }, { status, headers: { "cache-control": "no-store" } })
}

async function readStream(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    for (;;) {
      const part = await reader.read()
      signal.throwIfAborted()
      if (part.done) return Buffer.concat(chunks, size)
      size += part.value.byteLength
      if (size > MAX_FORM) {
        cancel()
        return problem(413, "Audio form is too large")
      }
      chunks.push(part.value)
    }
  } finally {
    signal.removeEventListener("abort", cancel)
    reader.releaseLock()
  }
}

function bodySize(body: BodyInit) {
  if (typeof body === "string") return Buffer.byteLength(body)
  if (body instanceof Blob) return body.size
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return body.byteLength
  return Infinity
}

export async function readAudio(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  signal: AbortSignal,
) {
  const original = input instanceof Request ? input : undefined
  const { pathname } = new URL(input instanceof Request ? input.url : input)
  if (pathname !== "/audio/transcriptions" && pathname !== "/v1/audio/transcriptions")
    return problem(404, "Warp Voice serves audio transcriptions")
  if ((init?.method ?? original?.method)?.toUpperCase() !== "POST")
    return problem(405, "Use POST for audio transcriptions")
  const headers = new Headers(init?.headers ?? original?.headers)
  if (!/^multipart\/form-data\s*;/i.test(headers.get("content-type") ?? ""))
    return problem(415, "Send audio as multipart/form-data")
  if (Number(headers.get("content-length")) > MAX_FORM) return problem(413, "Audio form is too large")

  // Magpie already hands us a Buffer. Avoid a Request, stream and Blob round trip.
  const body = init?.body ?? original?.body
  const bytes = body instanceof ReadableStream ? await readStream(body, signal) : body
  if (bytes instanceof Response) return bytes
  if (!bytes) return problem(400, "An audio file is required")
  if (bodySize(bytes) > MAX_FORM) return problem(413, "Audio form is too large")
  const form = await new Response(bytes, { headers }).formData()
  const file = form.get("file")
  if (!(file instanceof File) || !file.size) return problem(400, "A WAV file is required")
  if (file.size > MAX_WAV) return problem(413, "WAV file exceeds 32 MiB")
  if ((form.get("response_format") ?? "json") !== "json")
    return problem(400, "Warp Voice supports response_format=json")
  if ((form.get("stream") ?? "false") !== "false") return problem(400, "Warp Voice returns one JSON response")
  const language = form.get("language"),
    prompt = form.get("prompt")
  if (language instanceof File || prompt instanceof File)
    return problem(400, "language and prompt must be text")
  return {
    clips: splitWav(Buffer.from(await file.arrayBuffer())),
    language: language || undefined,
    prompt: prompt || undefined,
  }
}
