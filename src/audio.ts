// Parler records mono PCM16. Keep short uploads byte-for-byte, including any RIFF metadata.
export type Clip = { wav: Buffer; seconds: number }
const TARGET_SECONDS = 40

// Prefer the quietest 120 ms near each evenly spaced cut. A midpoint wins ties.
function pause(pcm: Buffer, center: number, rate: number) {
  const width = Math.max(1, Math.round(rate * 0.12))
  let best = center
  let minimum = Infinity
  for (let distance = 0; distance < rate * 5; distance += width) {
    const candidates = distance === 0 ? [center] : [center + distance, center - distance]
    for (const mid of candidates) {
      const start = mid - Math.floor(width / 2)
      let energy = 0
      for (let i = start; i < start + width; i++) energy += pcm.readInt16LE(i * 2) ** 2
      if (energy === 0) return mid
      if (energy < minimum) {
        minimum = energy
        best = mid
      }
    }
  }
  return best
}

function wrap(pcm: Buffer, format: Buffer) {
  const wav = Buffer.allocUnsafe(44 + pcm.length)
  wav.write("RIFF", 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write("WAVEfmt ", 8)
  wav.writeUInt32LE(16, 16)
  format.copy(wav, 20, 0, 16)
  wav.write("data", 36)
  wav.writeUInt32LE(pcm.length, 40)
  pcm.copy(wav, 44)
  return wav
}

export function splitWav(wav: Buffer): Clip[] {
  if (wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE")
    throw new Error("Expected WAV")
  let format: Buffer | undefined
  let pcm: Buffer | undefined
  for (let pos = 12; pos + 8 <= wav.length; ) {
    const id = wav.toString("latin1", pos, pos + 4)
    const size = wav.readUInt32LE(pos + 4)
    const start = pos + 8,
      end = start + size
    if (end > wav.length) throw new Error("Truncated chunk")
    if (id === "fmt ") format = wav.subarray(start, end)
    if (id === "data") {
      if (pcm) throw new Error("Multiple audio tracks")
      pcm = wav.subarray(start, end)
    }
    pos = end + (size % 2)
  }
  if (!pcm?.length || !format || format.length < 16) throw new Error("Missing WAV audio")
  const byteRate = format.readUInt32LE(8)
  if (!byteRate) throw new Error("Missing byte rate")
  const seconds = pcm.length / byteRate
  const rate = format.readUInt32LE(4)
  if (format.readUInt16LE(0) !== 1 || format.readUInt16LE(2) !== 1 || format.readUInt16LE(14) !== 16)
    return [{ wav, seconds }]
  if (rate * 2 !== byteRate || pcm.length % 2 || rate < 8000 || rate > 192000)
    throw new Error("Invalid PCM16")
  if (seconds <= 60) return [{ wav, seconds }]
  const count = Math.ceil(seconds / TARGET_SECONDS)
  const clips: Clip[] = []
  let start = 0
  for (let i = 1; i <= count; i++) {
    const end = i === count ? pcm.length : 2 * pause(pcm, Math.round((pcm.length * i) / (2 * count)), rate)
    clips.push({ wav: wrap(pcm.subarray(start, end), format), seconds: (end - start) / byteRate })
    start = end
  }
  return clips
}
