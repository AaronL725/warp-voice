import { type GetAuth, SERVER } from "./auth.ts"
import type { Post } from "./http2.ts"
import { object } from "./json.ts"

const USAGE_OPERATION = "GetRequestLimitInfo"
const USAGE_QUERY = `query GetRequestLimitInfo($requestContext: RequestContext!) {
  user(requestContext: $requestContext) {
    ... on UserOutput {
      user {
        requestLimitInfo {
          isUnlimitedVoice
          voiceRequestLimit
          voiceRequestsUsedSinceLastRefresh
          nextRefreshTime
        }
      }
    }
  }
}`
const platforms: Record<string, string> = { linux: "Linux", darwin: "macOS", win32: "Windows" }
const OS_CATEGORY = platforms[process.platform] ?? process.platform

function clientVersion(env = process.env) {
  const version = env.MAGPIE_WARP_CLIENT_VERSION || env.WARP_CLIENT_VERSION
  return typeof version === "string" && /^v?0\.\d{4}\.\d{2}\.\d{2}\.\d{2}\.\d{2}\.[\w.-]{1,64}$/.test(version)
    ? version
    : "v0.2026.11.18.08.17.stable_04"
}

export const warpHeaders = (token: string) => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
  accept: "application/json",
  "accept-encoding": "identity",
  "x-warp-client-version": clientVersion(),
  "x-warp-os-category": OS_CATEGORY,
})
export async function voiceUsage(getAuth: GetAuth, post: Post, signal?: AbortSignal) {
  const unknown = (error: string) => ({ error, windows: [] })
  try {
    const auth = await getAuth()
    if (!auth?.access) return unknown("Sign in to Warp Voice in Magpie")
    const headers = warpHeaders(auth.access)
    const body = JSON.stringify({
      operationName: USAGE_OPERATION,
      query: USAGE_QUERY,
      variables: {
        requestContext: {
          clientContext: { version: headers["x-warp-client-version"] },
          osContext: { category: OS_CATEGORY },
        },
      },
    })
    const deadline = AbortSignal.timeout(10_000)
    const response = await post(
      `${SERVER}/graphql/v2?op=${USAGE_OPERATION}`,
      headers,
      body,
      signal ? AbortSignal.any([signal, deadline]) : deadline,
    )
    const status = Number(response.headers[":status"])
    if (status !== 200) return unknown(`Warp Voice quota request returned HTTP ${status}`)
    const root: unknown = JSON.parse(response.body.toString())
    const info = ["data", "user", "user", "requestLimitInfo"].reduce<Record<string, unknown>>(
      (o, key) => object(o[key]),
      object(root),
    )
    const name = "Voice requests"
    if (info.isUnlimitedVoice === true) return { windows: [{ name, display: "Unlimited" }] }

    const limit = info.voiceRequestLimit,
      reportedUsed = info.voiceRequestsUsedSinceLastRefresh
    if (
      info.isUnlimitedVoice !== false ||
      typeof limit !== "number" ||
      !Number.isSafeInteger(limit) ||
      limit < 0 ||
      typeof reportedUsed !== "number" ||
      !Number.isSafeInteger(reportedUsed) ||
      reportedUsed < 0
    ) {
      return unknown("Warp did not return Voice quota information")
    }
    const reset = typeof info.nextRefreshTime === "string" ? Date.parse(info.nextRefreshTime) : NaN
    // Warp's desktop client clears quota spent in the previous period once its reset has passed.
    const now = Date.now()
    const amount = reset <= now ? 0 : reportedUsed
    const remaining = Math.max(0, limit - amount)
    return {
      windows: [
        {
          name,
          amount,
          limit,
          unit: "requests",
          used: limit > 0 ? (amount / limit) * 100 : 100,
          display: `${remaining} / ${limit} requests left`,
          ...(reset > now ? { resetsAt: new Date(reset).toISOString() } : {}),
        },
      ],
    }
  } catch {
    return unknown("Unable to read Warp Voice quota")
  }
}
