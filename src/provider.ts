import { authMethods, exchange, type GetAuth, SERVER, type Session } from "./auth.ts"
import { createH2Post, type Post } from "./http2.ts"
import { transcribe } from "./transcribe.ts"
import { voiceUsage } from "./warp.ts"

const PROVIDER = "warp-voice"
const BASE_URL = `${SERVER}/v1`
const postWarp = createH2Post()
export function createPlugin(post: Post = postWarp) {
  return {
    async config(cfg: { provider?: Record<string, unknown> }) {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: "Warp Voice",
        npm: "@ai-sdk/openai-compatible",
        api: BASE_URL,
        models: {
          wispr: { name: "Wispr Flow", tool_call: false, modalities: { input: ["audio"], output: ["text"] } },
        },
      }
    },
    auth: {
      provider: PROVIDER,
      refreshLead: 5 * 60 * 1000,
      methods: authMethods,
      async refresh(auth: Session) {
        if (auth?.refresh) return exchange(auth.refresh)
      },
      async usage(getAuth: GetAuth, _provider: unknown, { signal }: { signal?: AbortSignal } = {}) {
        return voiceUsage(getAuth, post, signal)
      },
      async loader(getAuth: GetAuth) {
        return {
          baseURL: BASE_URL,
          apiKey: PROVIDER,
          fetch: (input: RequestInfo | URL, init?: RequestInit) => transcribe(input, init, getAuth, post),
        }
      },
    },
  }
}
