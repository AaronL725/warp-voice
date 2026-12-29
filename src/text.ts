// Wispr Flow formats spoken lists as HTML. Callers of an OpenAI-style transcription API paste the
// text as is, so known block tags become plain-text lines.
const BLOCK_TAG = /<\/?(?:ol|ul|li|p|br)\b[^>]*>/i
const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'",
}

export function plainText(text: string) {
  if (!BLOCK_TAG.test(text)) return text
  let out = text
  let previous: string
  // Innermost lists first, so a nested list becomes indented lines inside its parent item.
  const innermost = /<(ol|ul)\b[^>]*>((?:(?!<(?:ol|ul)\b)[\s\S])*?)<\/\1\s*>/gi
  do {
    previous = out
    out = out.replace(innermost, (_, tag: string, inner: string) => {
      let n = 0
      const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)(?:<\/li\s*>|(?=<li\b)|$)/gi)].map(
        ([, item]) => {
          const [first = "", ...rest] = (item ?? "").trim().split("\n")
          const marker = tag.toLowerCase() === "ol" ? `${++n}. ` : "- "
          return [marker + first.trim(), ...rest.map((line) => `   ${line}`)].join("\n")
        },
      )
      return `\n${items.join("\n")}\n`
    })
  } while (out !== previous)
  out = out
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p\s*>/gi, "\n\n")
    .replace(/<\/?(?:p|li|ol|ul)\b[^>]*>/gi, "")
  out = out.replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (entity, name: string) => ENTITIES[name] ?? entity)
  const trailing = /\s$/.test(text) ? " " : ""
  return (
    out
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + trailing
  )
}

export function joinText(parts: string[]) {
  let output = ""
  for (const part of parts) {
    const text = part.trim()
    if (!text) continue
    if (output) {
      if (/^(?:\d+\.|-) /.test(text) || /(?:^|\n)(?:\d+\.|-) [^\n]*$/.test(output)) output += "\n"
      else if (
        !/[\p{Script=Han}。！？；：、，]$/u.test(output) &&
        !/^[\p{Script=Han}.,!?。！？、，]/u.test(text)
      )
        output += " "
    }
    output += text
  }
  return output
}
