import { setTimeout as sleep } from "node:timers/promises"
import { fields, object } from "./json.ts"

export const SERVER = "https://app.warp.dev"
// Warp's public Firebase project identifier. Magpie owns the user's credentials.
const FIREBASE_KEY = "AIzaSyBdy3O3S9hrdayLJxJ7mriBR4qgUaUygAs"
const TOKEN_URL = `https://securetoken.googleapis.com/v1/token?key=${FIREBASE_KEY}`
const CUSTOM_TOKEN_URL = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${FIREBASE_KEY}`
const CLI_CLIENT_ID = "warp-agent-cli"
const EXPIRED =
  /invalid_grant|token_expired|invalid[ _]refresh|invalid_custom_token|custom_token_mismatch|user_disabled|user_not_found/i

export type Session = { access: string; refresh?: string; expires?: number }
export type GetAuth = () => Promise<Session | null | undefined>
type Context = { signal?: AbortSignal }

function jwtClaims(token: string) {
  const payload = token.split(".")[1]
  if (!payload) return {}
  try {
    return object(JSON.parse(Buffer.from(payload, "base64url").toString()))
  } catch {
    return {}
  }
}

async function postForm(url: string, params: Record<string, string>, signal: AbortSignal) {
  return fetch(url, {
    method: "POST",
    body: new URLSearchParams(params).toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    signal,
    redirect: "error",
  })
}

// Keep both exchanges within Magpie's 15-second refresh window.
export async function exchange(token: string, { custom, signal }: Context & { custom?: boolean } = {}) {
  const claims = jwtClaims(token)
  custom ??=
    typeof claims.uid === "string" &&
    claims.aud === "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit"
  const proxy = `${SERVER}/proxy/${custom ? "customToken" : "token"}?key=${FIREBASE_KEY}`
  const form: Record<string, string> = custom
    ? { returnSecureToken: "true", token }
    : { grant_type: "refresh_token", refresh_token: token }
  let failure: Error | undefined
  for (const url of [custom ? CUSTOM_TOKEN_URL : TOKEN_URL, proxy]) {
    const timeout = AbortSignal.timeout(6500)
    signal?.throwIfAborted()
    const attempt = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      const res = await postForm(url, form, attempt)
      const data = await fields(res)
      const access = data.id_token ?? data.idToken
      const refresh = data.refresh_token ?? data.refreshToken ?? (custom ? undefined : token)
      const seconds = Number(data.expires_in ?? data.expiresIn ?? 3600)
      if (
        res.ok &&
        typeof access === "string" &&
        access &&
        typeof refresh === "string" &&
        refresh &&
        Number.isFinite(seconds) &&
        seconds > 0
      ) {
        return { access, refresh, expires: Date.now() + seconds * 1000 }
      }
      const code = typeof data.error === "string" ? data.error : object(data.error).message
      if (EXPIRED.test(typeof code === "string" ? code : "")) {
        throw Object.assign(new Error("Warp rejected the credential. Sign in again."), {
          status: 401,
          signIn: "expired",
        })
      }
      failure = Object.assign(new Error("Warp's token service did not return a usable credential"), {
        status: res.status >= 400 ? res.status : 502,
      })
    } catch (error) {
      signal?.throwIfAborted()
      if (object(error).signIn === "expired") throw error
      failure = Object.assign(new Error("Warp's token service is unreachable"), { status: 503 })
    }
  }
  throw failure
}

function signedIn(token: Awaited<ReturnType<typeof exchange>>) {
  const claims = jwtClaims(token.access)
  const email = typeof claims.email === "string" ? claims.email : undefined
  const uid =
    typeof claims.sub === "string"
      ? claims.sub
      : typeof claims.user_id === "string"
        ? claims.user_id
        : undefined
  return { type: "success", ...token, accountId: email || uid || "warp-voice", metadata: { email, uid } }
}

export async function deviceLogin(signal?: AbortSignal, wait = sleep) {
  const timeout = AbortSignal.timeout(10_000)
  const response = await postForm(
    `${SERVER}/api/v1/oauth/device/auth`,
    { client_id: CLI_CLIENT_ID },
    signal ? AbortSignal.any([signal, timeout]) : timeout,
  )
  const device = await fields(response)
  const ttl = device.expires_in
  const verificationUri = device.verification_uri_complete ?? device.verification_uri
  const url = typeof verificationUri === "string" ? URL.parse(verificationUri) : null
  if (
    !response.ok ||
    url?.origin !== SERVER ||
    url.username ||
    url.password ||
    typeof device.device_code !== "string" ||
    !device.device_code ||
    typeof device.user_code !== "string" ||
    !device.user_code ||
    typeof ttl !== "number" ||
    !Number.isSafeInteger(ttl) ||
    ttl <= 0 ||
    ttl > 86400
  ) {
    throw new Error("Warp did not return a usable device sign-in")
  }
  url.searchParams.set("user_code", device.user_code)
  const expires = Date.now() + ttl * 1000
  const interval = device.interval
  const deviceCode = device.device_code
  return {
    url: url.href,
    instructions: "Open the full link in a browser on any device and approve the sign-in.",
    method: "auto",
    async callback(_code: unknown, { signal: callbackSignal }: Context = {}) {
      let delay =
        typeof interval === "number" && Number.isSafeInteger(interval) && interval > 0
          ? interval * 1000
          : 5000
      const expired = () => ({ type: "failed", error: "The Warp device code expired. Start sign-in again." })
      const remaining = expires - Date.now()
      if (remaining <= 0) return expired()
      const deadline = AbortSignal.timeout(remaining)
      const pollSignal = callbackSignal ? AbortSignal.any([callbackSignal, deadline]) : deadline
      try {
        for (;;) {
          await wait(Math.min(delay, Math.max(0, expires - Date.now())), undefined, { signal: pollSignal })
          pollSignal.throwIfAborted()
          if (Date.now() >= expires) return expired()
          const poll = await postForm(
            `${SERVER}/api/v1/oauth/token`,
            {
              client_id: CLI_CLIENT_ID,
              grant_type: "urn:ietf:params:oauth:grant-type:device_code",
              device_code: deviceCode,
            },
            pollSignal,
          )
          const data = await fields(poll)
          if (poll.ok && typeof data.access_token === "string" && data.access_token) {
            return signedIn(await exchange(data.access_token, { custom: true, signal: pollSignal }))
          }
          if (data.error === "authorization_pending") continue
          if (data.error === "slow_down") {
            delay += 5000
            continue
          }
          if (data.error === "expired_token") return expired()
          return {
            type: "failed",
            error: data.error === "access_denied" ? "Warp sign-in was denied" : "Warp device sign-in failed",
          }
        }
      } catch (error) {
        callbackSignal?.throwIfAborted()
        if (deadline.aborted) return expired()
        throw error
      }
    },
  }
}

export const authMethods = [
  {
    type: "oauth",
    label: "Sign in to Warp with a device code",
    authorize: (_inputs: unknown, { signal }: Context = {}) => deviceLogin(signal),
  },
  {
    type: "oauth",
    label: "Warp refresh token",
    prompts: [
      {
        type: "text",
        key: "refresh_token",
        message: "Warp refresh token",
        validate: (value: unknown) =>
          typeof value === "string" && value.trim() ? undefined : "A refresh token is required",
      },
    ],
    async authorize(inputs: { refresh_token?: string }) {
      const token = typeof inputs?.refresh_token === "string" ? inputs.refresh_token.trim() : ""
      if (!token) throw new Error("A Warp refresh token is required")
      return {
        url: "",
        instructions: "",
        method: "auto",
        callback: async (_code: unknown, { signal }: Context = {}) =>
          signedIn(await exchange(token, { signal })),
      }
    },
  },
]
