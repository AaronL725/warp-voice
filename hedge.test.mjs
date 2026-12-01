import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { hedged, hedgeDelay, plainText, wavSeconds } = _internal
const ok = (body = "ok", status = 200) => ({ headers: { ":status": status }, body: Buffer.from(body) })
const never = (signal) => new Promise((_resolve, reject) => {
  signal.addEventListener("abort", () => reject(signal.reason), { once: true })
})

test("a slow request gets one backup on a fresh connection and the loser is cancelled", async () => {
  const calls = []
  const response = await hedged((signal, fresh) => {
    calls.push({ signal, fresh })
    return fresh ? ok("backup") : never(signal)
  }, 20, new AbortController().signal)
  expect(response.body.toString()).toBe("backup")
  expect(calls.map((call) => call.fresh)).toEqual([false, true])
  expect(calls[0].signal.aborted).toBe(true)
})

test("a prompt answer never starts the backup", async () => {
  let calls = 0
  const response = await hedged(async () => { calls++; return ok() }, 20, new AbortController().signal)
  expect(response.body.toString()).toBe("ok")
  await new Promise((resolve) => setTimeout(resolve, 40))
  expect(calls).toBe(1)
})

test("final client errors are returned at once without a second request", async () => {
  let calls = 0
  const response = await hedged(async () => { calls++; return ok("quota", 429) }, 0, new AbortController().signal)
  expect(response.headers[":status"]).toBe(429)
  expect(calls).toBe(1)
})

test("a broken connection or 5xx is replaced at once on a fresh connection", async () => {
  const seen = []
  const response = await hedged(async (_signal, fresh) => {
    seen.push(fresh)
    if (!fresh) throw new Error("connection reset")
    return ok("recovered")
  }, 60_000, new AbortController().signal)
  expect(response.body.toString()).toBe("recovered")
  expect(seen).toEqual([false, true])

  let calls = 0
  const failed = await hedged(async () => { calls++; return ok("bad gateway", 502) }, 60_000, new AbortController().signal)
  expect(failed.headers[":status"]).toBe(502)
  expect(calls).toBe(2)
})

test("a 5xx waits for the backup still running", async () => {
  const backup = Promise.withResolvers()
  const pending = hedged(async (_signal, fresh) => fresh ? backup.promise : ok("upstream", 503), 60_000,
    new AbortController().signal)
  backup.resolve(ok("backup"))
  expect((await pending).body.toString()).toBe("backup")
})

test("hedging can be disabled, and then a failure is not resent", async () => {
  expect(hedgeDelay(10, { WARP_VOICE_HEDGE: "off" })).toBe(Infinity)
  expect(hedgeDelay(10, {})).toBe(3100)
  let calls = 0
  await expect(hedged(async () => { calls++; throw new Error("reset") }, Infinity, new AbortController().signal))
    .rejects.toThrow("reset")
  expect(calls).toBe(1)
})

test("a caller abort cancels every attempt and starts no backup", async () => {
  const controller = new AbortController()
  const signals = []
  const pending = hedged((signal) => { signals.push(signal); return never(signal) }, 20, controller.signal)
  controller.abort()
  await expect(pending).rejects.toHaveProperty("name", "AbortError")
  await new Promise((resolve) => setTimeout(resolve, 40))
  expect(signals).toHaveLength(1)
})

test("Wispr's HTML lists become plain text and other text is untouched", () => {
  const html = "计划如下。\n\n<ol><li>确认覆盖率。</li><li>检查负载。</li></ol>\n\n如果有问题请告诉我。 "
  expect(plainText(html)).toBe("计划如下。\n\n1. 确认覆盖率。\n2. 检查负载。\n\n如果有问题请告诉我。 ")
  expect(plainText("<ul><li>Milk &amp; eggs<ol><li>Fresh</li></ol></li><li>Bread</li></ul>"))
    .toBe("- Milk & eggs\n   1. Fresh\n- Bread")
  expect(plainText("<p>One</p><p>Two<br>Three</p>")).toBe("One\n\nTwo\nThree")
  expect(plainText("if a < b && c > d then &amp; stays")).toBe("if a < b && c > d then &amp; stays")
})

test("audio length is read from the WAV byte rate", () => {
  const wav = Buffer.alloc(44 + 64000)
  wav.write("RIFF", 0, "latin1"); wav.write("WAVE", 8, "latin1"); wav.write("fmt ", 12, "latin1")
  wav.writeUInt32LE(32000, 28)
  expect(wavSeconds(wav)).toBe(2)
  wav.writeUInt32LE(96000, 28)
  expect(wavSeconds(wav)).toBeCloseTo(2 / 3)
})
