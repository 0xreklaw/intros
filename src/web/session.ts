import { createHmac } from "node:crypto"
import { secretsMatch } from "../mcp/auth"

/** HttpOnly cookie set after the password form. It is not the password itself. */
export const SESSION_COOKIE = "intros_session"

const MAX_AGE = 60 * 60 * 24 * 30

export function sessionValue(password: string): string {
  return createHmac("sha256", password)
    .update("intros-session")
    .digest("base64url")
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null
  for (const part of header.split(";")) {
    const trimmed = part.trim()
    const eq = trimmed.indexOf("=")
    if (eq < 0) continue
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1) || null
  }
  return null
}

export function hasSession(
  cookieHeader: string | null,
  password: string
): boolean {
  const value = readCookie(cookieHeader, SESSION_COOKIE)
  if (!value) return false
  return secretsMatch(value, sessionValue(password))
}

export function sessionCookie(password: string): {
  name: string
  value: string
  options: {
    httpOnly: true
    sameSite: "lax"
    secure: boolean
    path: "/"
    maxAge: number
  }
} {
  return {
    name: SESSION_COOKIE,
    value: sessionValue(password),
    options: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: MAX_AGE,
    },
  }
}

/** Where to send someone after they enter the password. Only a local path. */
export function safeNext(value: string | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/"
  if (value === "/login" || value.startsWith("/login?")) return "/"
  return value
}

export type AppAccess =
  "allow" | "home" | "unavailable" | "login" | "unauthorized"

/**
 * What to do with a request for the website. MCP is decided separately.
 * A page without a session is sent to the password form. An API call without
 * one gets 401 and no basic-auth challenge, so the browser does not pop a dialog.
 */
export function appAccess(input: {
  pathname: string
  method: string
  accept: string | null
  rsc: string | null
  authorized: boolean
  passwordSet: boolean
  production: boolean
}): AppAccess {
  if (!input.passwordSet) return input.production ? "unavailable" : "allow"
  if (input.authorized && input.pathname === "/login" && input.method === "GET")
    return "home"
  if (input.authorized) return "allow"
  if (input.pathname === "/login" && input.method === "GET") return "allow"
  if (input.pathname === "/api/login" && input.method === "POST") return "allow"

  const accept = input.accept ?? ""
  const page =
    !input.pathname.startsWith("/api") &&
    (accept.includes("text/html") ||
      accept.includes("text/x-component") ||
      input.rsc === "1")
  return page ? "login" : "unauthorized"
}
