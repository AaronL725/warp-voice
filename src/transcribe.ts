import type { Clip } from "./audio.ts"
import { type GetAuth, SERVER } from "./auth.ts"
import { problem, readAudio } from "./form.ts"
import { hedgeDelay, hedged } from "./hedge.ts"
import type { Post } from "./http2.ts"
import { result } from "./reply.ts"
import { joinText } from "./text.ts"
import { warpHeaders } from "./warp.ts"

export async function transcribe(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  getAuth: GetAuth,
  post: Post,
) {
  const caller = init?.signal ?? (input instanceof Request ? input.signal : null)
  const timeout = AbortSignal.timeout(120_000)
  const stop = new AbortController()
  const signal = AbortSignal.any(caller ? [caller, timeout, stop.signal] : [timeout, stop.signal])
  try {
    signal.throwIfAborted()
    const audio = await readAudio(input, init, signal).catch(() => {
      signal.throwIfAborted()
      return problem(400, "Send a valid multipart WAV file")
    })
    if (audio instanceof Response) return audio
    const auth = await getAuth()
    if (!auth?.access) return problem(401, "Sign in to Warp Voice in Magpie")
    if (auth.expires && auth.expires <= Date.now())
      return problem(503, "Warp Voice could not refresh the sign-in")
    const headers: Record<string, string> = warpHeaders(auth.access)
    const team = process.env.WARP_VOICE_TEAM_UID?.trim()
    if (team) headers["x-warp-team-uid"] = team
    const { clips, language, prompt } = audio
    const send = async ({ wav, seconds }: Clip) => {
      signal.throwIfAborted()
      const body = JSON.stringify({ provider: "wispr", audio: wav.toString("base64"), language, prompt })
      const reply = await hedged(
        (attempt, fresh) => post(`${SERVER}/ai/transcribe`, headers, body, attempt, { fresh }),
        hedgeDelay(seconds),
        signal,
      )
      signal.throwIfAborted()
      const value = result(reply, auth)
      if (value instanceof Response) throw value
      return value
    }
    const [first] = clips
    if (clips.length === 1 && first) return (await send(first)).response()
    const parts = clips.entries()
    const text: string[] = []
    async function worker() {
      for (const [i, clip] of parts) text[i] = (await send(clip)).text
    }
    await Promise.all(Array.from({ length: Math.min(3, clips.length) }, worker))
    return Response.json({ text: joinText(text) }, { headers: { "cache-control": "no-store" } })
  } catch (error) {
    stop.abort()
    if (caller?.aborted) return problem(499, "Request cancelled")
    if (timeout.aborted) return problem(504, "Warp Voice timed out")
    if (error instanceof Response) return error
    return problem(502, "Warp Voice did not return a transcription")
  }
}
