import { env } from "../config"

/**
 * Minimal treg HTTP client. Docs: https://treg.to/llms.txt and https://treg.to/integrate.md
 *
 * - Auth: org-scoped token in `X-Treg-Token` (never a provider key; treg holds those).
 * - Billing tags: `X-Treg-Meta` carries tenant/feature so spend can be invoiced per tenant.
 * - Response headers: `X-Treg-Call-Id` (store it), `X-Treg-Cost-Micro`, `X-Treg-Served-By`.
 * - Failed upstream calls are not billed.
 * - At most two calls are in flight. A full treg database pool answers 503 and asks for a
 *   retry; more parallel calls make that worse. A timeout, a 503, or an upstream "please
 *   retry" is sent again after a pause.
 */

/** How many treg calls may be open at once, so a burst cannot fill treg's pool. */
const MAX_IN_FLIGHT = 2
const ATTEMPTS = 3

let inFlight = 0
const waiting: Array<() => void> = []

function acquire(): Promise<void> {
  if (inFlight < MAX_IN_FLIGHT) {
    inFlight += 1
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    waiting.push(() => {
      inFlight += 1
      resolve()
    })
  })
}

function release(): void {
  inFlight -= 1
  waiting.shift()?.()
}

/** A dropped call or a saturated pool is worth another try. A bad request is not. */
export function tregShouldRetry(status: number, error: string | null): boolean {
  const message = error ?? ""
  if (/not configured/i.test(message)) return false
  if (status === 400) return /please retry|try again/i.test(message)
  if (
    status === 408 ||
    status === 425 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  )
    return true
  if (status === 0)
    return /timeout|unreachable|fetch failed|ECONNRESET|terminated|socket/i.test(
      message
    )
  return false
}

/** Whether a finished import failed because treg dropped the call. */
export function tregShouldRetryMessage(message: string | null): boolean {
  if (!message) return false
  return /treg unreachable|aborted due to timeout|treg_saturated|pool is saturated|please retry|\btreg 50[0234]\b|\btreg 429\b/i.test(
    message
  )
}

/** Pause before attempt `retry` (0 is the first retry). A saturated pool waits longer. */
export function tregBackoffMs(status: number, retry: number): number {
  if (status === 503 || status === 429)
    return [5_000, 15_000, 30_000][retry] ?? 30_000
  return [3_000, 10_000, 20_000][retry] ?? 20_000
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Send until the call works, the error is permanent, or the attempts run out.
 * `send` holds the in-flight slot for one attempt. The pause happens outside it.
 */
export async function runTregAttempts(
  send: () => Promise<TregCallResult>,
  pause: (ms: number) => Promise<void> = sleep
): Promise<TregCallResult> {
  let last: TregCallResult = {
    ok: false,
    status: 0,
    body: null,
    callId: null,
    costMicro: 0,
    servedBy: null,
    error: "treg call failed",
  }
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt > 0) await pause(tregBackoffMs(last.status, attempt - 1))
    last = await send()
    if (last.ok || !tregShouldRetry(last.status, last.error)) break
  }
  return last
}

export interface TregCallResult<T = unknown> {
  ok: boolean
  status: number
  body: T | null
  callId: string | null
  costMicro: number
  servedBy: string | null
  error: string | null
}

export function tregConfigured(): boolean {
  return Boolean(env.TREG_API_KEY)
}

export async function tregCall<T = Record<string, unknown>>(params: {
  toolId: string
  /** JSON body for routed tools (POST). Ignored when `query` is set. */
  body?: Record<string, unknown>
  /** Query string for catalog tools that take GET parameters. Undefined values are dropped. */
  query?: Record<string, string | number | undefined>
  tenantSlug: string
  feature: string
  /** Per-call ceiling in USD. treg refuses with 402 if the reserve would exceed it. */
  maxCostUsd?: number
  /** Ask treg to keep looking past an off-domain email hit. */
  domainStrict?: boolean
}): Promise<TregCallResult<T>> {
  if (!tregConfigured()) {
    return {
      ok: false,
      status: 0,
      body: null,
      callId: null,
      costMicro: 0,
      servedBy: null,
      error:
        "treg is not configured. Set TREG_API_KEY in .env and restart the server.",
    }
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "X-Treg-Token": env.TREG_API_KEY!,
    // Values: letters, digits, . _ - : only. Tenant slugs are constrained to that set.
    "X-Treg-Meta": `tenant=${params.tenantSlug}, feature=${params.feature}`,
    "X-Treg-Route-Max-Cost": String(params.maxCostUsd ?? 0.05),
  }
  if (params.domainStrict) headers["X-Treg-Route-Domain-Match"] = "strict"

  const once = async (): Promise<TregCallResult<T>> => {
    let res: Response
    let text: string
    try {
      const url = new URL(
        `${env.TREG_BASE_URL.replace(/\/$/, "")}/call/${params.toolId}`
      )
      if (params.query) {
        for (const [key, value] of Object.entries(params.query)) {
          if (value !== undefined && value !== "")
            url.searchParams.set(key, String(value))
        }
      }
      res = await fetch(url, {
        method: params.query ? "GET" : "POST",
        headers,
        body: params.query ? undefined : JSON.stringify(params.body ?? {}),
        signal: AbortSignal.timeout(45_000),
      })
      text = await res.text()
    } catch (err) {
      return {
        ok: false,
        status: 0,
        body: null,
        callId: null,
        costMicro: 0,
        servedBy: null,
        error: `treg unreachable: ${(err as Error).message}`,
      }
    }

    let parsed: unknown = null
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }

    const callId = res.headers.get("x-treg-call-id")
    const costMicro = Number(res.headers.get("x-treg-cost-micro")) || 0
    const servedBy = res.headers.get("x-treg-served-by")

    if (!res.ok) {
      const obj = (parsed ?? {}) as {
        error?: string
        message?: string
        detail?: unknown
      }
      const detail = typeof obj.detail === "string" ? obj.detail : null
      const reason = obj.message ?? obj.error ?? detail ?? text.slice(0, 200)
      return {
        ok: false,
        status: res.status,
        body: null,
        callId,
        costMicro,
        servedBy,
        error: `treg ${res.status}: ${reason}`,
      }
    }

    return {
      ok: true,
      status: res.status,
      body: (parsed ?? {}) as T,
      callId,
      costMicro,
      servedBy,
      error: null,
    }
  }

  // The pause sits outside the slot, so a saturated pool is not held open while we wait.
  return runTregAttempts(async () => {
    await acquire()
    try {
      return await once()
    } finally {
      release()
    }
  }) as Promise<TregCallResult<T>>
}
