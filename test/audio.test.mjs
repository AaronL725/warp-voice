import { expect, test } from "bun:test"
import { splitWav } from "../src/audio.ts"
import { createPlugin } from "../src/provider.ts"
import { joinText } from "../src/text.ts"

function recording(seconds, rate = 16000) {
  const header = Buffer.from(
    "524946462800000057415645666d74201000000001000100803e0000007d0000020010006461746104000000",
    "hex",
  )
  const bytes = seconds * rate * 2
  header.writeUInt32LE(bytes + 36, 4)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt32LE(bytes, 40)
  return Buffer.concat([header, Buffer.alloc(bytes, 32)])
}

async function transcribe(wav, post) {
  const loader = await createPlugin(post).auth.loader(async () => ({ access: "synthetic" }))
  const form = new FormData()
  form.set("file", new File([wav], "dictation.wav", { type: "audio/wav" }))
  form.set("language", "zh-CN")
  form.set("prompt", "Test")
  const req = new Request(`${loader.baseURL}/audio/transcriptions`, { method: "POST", body: form })
  return loader.fetch(req.url, {
    method: "POST",
    headers: req.headers,
    body: Buffer.from(await req.arrayBuffer()),
  })
}

test("read duration from fmt and data, skipping padded metadata", () => {
  const raw = recording(2, 48000)
  const wav = Buffer.concat([
    raw.subarray(0, 12),
    Buffer.from("4a554e4b01000000ff00", "hex"),
    raw.subarray(12),
  ])
  wav.writeUInt32LE(wav.length - 8, 4)
  const [clip] = splitWav(wav)
  expect(clip.seconds).toBe(2)
  expect(clip.wav).toBe(wav)
  expect(() => splitWav(wav.subarray(0, -3))).toThrow()
})

test("each sample occurs once and a nearby pause moves the cut", () => {
  const wav = recording(80)
  wav.fill(0, 44 + 42 * 32000, 44 + 43 * 32000)
  const clips = splitWav(wav)
  expect(clips).toHaveLength(2)
  expect(clips[0].seconds).toBeGreaterThan(42)
  expect(clips[0].seconds).toBeLessThan(43)
  for (const { wav: part } of clips) {
    expect(part.readUInt32LE(4)).toBe(part.length - 8)
    expect(part.readUInt32LE(40)).toBe(part.length - 44)
  }
  expect(Buffer.concat(clips.map((c) => c.wav.subarray(44))).equals(wav.subarray(44))).toBe(true)
})

test("a recording over 12 MiB has bounded parallelism and ordered output", async () => {
  let running = 0,
    peak = 0,
    count = 0
  const res = await transcribe(recording(400), async (_url, _headers, body) => {
    const { audio, language, prompt } = JSON.parse(body)
    expect([language, prompt]).toEqual(["zh-CN", "Test"])
    expect(Buffer.from(audio, "base64").length).toBe(40 * 32000 + 44)
    peak = Math.max(peak, ++running)
    const index = ++count
    await Bun.sleep(index === 1 ? 30 : 2)
    running--
    return { headers: { ":status": 200 }, body: Buffer.from(JSON.stringify({ text: String(index) })) }
  })
  expect(peak).toBe(3)
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ text: "1 2 3 4 5 6 7 8 9 10" })
})

test("a failed chunk aborts siblings and never returns partial text", async () => {
  let calls = 0,
    aborts = 0
  const res = await transcribe(recording(180), async (_url, _headers, _body, signal) => {
    if (++calls === 2) return { headers: { ":status": 429 }, body: Buffer.from("{}") }
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => {
        aborts++
        reject(signal.reason)
      }),
    )
  })
  expect(res.status).toBe(429)
  expect(calls).toBe(3)
  expect(aborts).toBe(2)
  expect(await res.json()).not.toHaveProperty("text")
})

test("join spoken Chinese, Latin words, silence and plain lists", () => {
  expect(joinText(["早上好。 ", "  ", "明天见！"])).toBe("早上好。明天见！")
  expect(joinText(["One", "two.", "- Three", "- Four"])).toBe("One two.\n- Three\n- Four")
})
