function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function object(value: unknown) {
  return isObject(value) ? value : {}
}

export async function fields(response: Response) {
  return object(await response.json().catch(() => null))
}
