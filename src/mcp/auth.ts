import { createHash, timingSafeEqual } from "node:crypto"

/**
 * Gate for the MCP endpoint. Agents that can set a header send
 * `Authorization: Bearer <APP_PASSWORD>`. Clients that can only store a URL
 * (ChatGPT's "no authentication") put the same password in `?token=` or as
 * `/mcp/<password>`. The website uses its own cookie and does not come through here.
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"])

export function secretsMatch(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest()
  const b = createHash("sha256").update(expected).digest()
  return timingSafeEqual(a, b)
}

/** Password from `Bearer <token>` or basic auth (any username). */
export function secretFromAuthorization(header: string | null): string | null {
  if (!header) return null
  if (header.startsWith("Bearer ")) {
    const token = header.slice("Bearer ".length).trim()
    return token || null
  }
  if (!header.startsWith("Basic ")) return null
  const decoded = Buffer.from(header.slice("Basic ".length), "base64").toString(
    "utf8"
  )
  const colon = decoded.indexOf(":")
  if (colon < 0) return null
  const password = decoded.slice(colon + 1)
  return password || null
}

export function hostName(host: string | null): string {
  if (!host) return ""
  const value = host.trim()
  if (value.startsWith("[")) {
    const end = value.indexOf("]")
    return end > 1 ? value.slice(1, end) : ""
  }
  return value.split(":")[0] ?? ""
}

/** `/mcp`, `/mcp/<token>`, or something else. A trailing slash is ignored. */
export function parseMcpPath(pathname: string): {
  isMcp: boolean
  pathOk: boolean
  pathToken?: string
} {
  const path = pathname.replace(/\/+$/, "") || "/"
  if (path === "/mcp") return { isMcp: true, pathOk: true }
  if (!path.startsWith("/mcp/")) return { isMcp: false, pathOk: false }
  const rest = path.slice("/mcp/".length)
  if (!rest || rest.includes("/")) return { isMcp: true, pathOk: false }
  try {
    return { isMcp: true, pathOk: true, pathToken: decodeURIComponent(rest) }
  } catch {
    return { isMcp: true, pathOk: false }
  }
}

export interface McpGateInput {
  password: string | undefined
  production: boolean
  authorization: string | null
  pathOk: boolean
  pathToken?: string
  queryToken?: string
  host: string | null
  origin: string | null
}

export type McpGateResult =
  { ok: true } | { ok: false; status: 401 | 403 | 404 | 503; message: string }

function presentedSecret(input: McpGateInput): string | null {
  return (
    secretFromAuthorization(input.authorization) ??
    input.queryToken ??
    input.pathToken ??
    null
  )
}

export function mcpGate(input: McpGateInput): McpGateResult {
  if (!input.pathOk) return { ok: false, status: 404, message: "Not found" }

  if (!input.password) {
    if (input.production) {
      return {
        ok: false,
        status: 503,
        message: "Set APP_PASSWORD to start the app.",
      }
    }
    const host = hostName(input.host)
    let originHost: string | null = null
    if (input.origin) {
      try {
        originHost = new URL(input.origin).hostname
      } catch {
        originHost = ""
      }
    }
    const local =
      LOCAL_HOSTS.has(host) &&
      (originHost === null || LOCAL_HOSTS.has(originHost))
    if (!local) {
      return {
        ok: false,
        status: 403,
        message: "Set APP_PASSWORD before exposing MCP.",
      }
    }
    return { ok: true }
  }

  const given = presentedSecret(input)
  if (given !== null && secretsMatch(given, input.password)) return { ok: true }
  return { ok: false, status: 401, message: "Password required." }
}
