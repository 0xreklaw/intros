import { NextResponse, type NextRequest } from "next/server"
import { env } from "@/src/config"
import {
  mcpGate,
  parseMcpPath,
  secretFromAuthorization,
  secretsMatch,
} from "@/src/mcp/auth"
import { appAccess, hasSession, safeNext } from "@/src/web/session"

/**
 * Puts the whole app behind one password. The website asks for it on the page
 * and then keeps a cookie. Agents send `Authorization: Bearer` with the same
 * password. Nothing here sends a basic-auth challenge, so the browser does not
 * open its sign-in dialog. The app spends money on every search, so it is not
 * served in production until APP_PASSWORD is set. `/api/health` stays open.
 */

function denied(status: number, message: string, bearer = false) {
  const headers = new Headers()
  if (bearer) headers.set("www-authenticate", 'Bearer realm="Intros"')
  return new NextResponse(message, { status, headers })
}

export function proxy(req: NextRequest) {
  if (req.nextUrl.pathname === "/api/health") return NextResponse.next()

  const mcp = parseMcpPath(req.nextUrl.pathname)
  if (mcp.isMcp) {
    if (req.method === "OPTIONS") return NextResponse.next()
    const gate = mcpGate({
      password: env.APP_PASSWORD,
      production: process.env.NODE_ENV === "production",
      authorization: req.headers.get("authorization"),
      pathOk: mcp.pathOk,
      pathToken: mcp.pathToken,
      queryToken: req.nextUrl.searchParams.get("token") ?? undefined,
      host: req.headers.get("host"),
      origin: req.headers.get("origin"),
    })
    if (!gate.ok) return denied(gate.status, gate.message, gate.status === 401)
    return NextResponse.next()
  }

  const expected = env.APP_PASSWORD
  const given = secretFromAuthorization(req.headers.get("authorization"))
  const authorized = Boolean(
    expected &&
    ((given !== null && secretsMatch(given, expected)) ||
      hasSession(req.headers.get("cookie"), expected))
  )
  const access = appAccess({
    pathname: req.nextUrl.pathname,
    method: req.method,
    accept: req.headers.get("accept"),
    rsc: req.headers.get("rsc"),
    authorized,
    passwordSet: Boolean(expected),
    production: process.env.NODE_ENV === "production",
  })

  if (access === "allow") return NextResponse.next()
  if (access === "home") {
    return NextResponse.redirect(new URL("/", req.url))
  }
  if (access === "unavailable") {
    return denied(503, "Set APP_PASSWORD to start the app.")
  }
  if (access === "login") {
    const url = new URL("/login", req.url)
    const next = safeNext(req.nextUrl.pathname + req.nextUrl.search)
    if (next !== "/") url.searchParams.set("next", next)
    return NextResponse.redirect(url)
  }
  return NextResponse.json({ error: "Password required." }, { status: 401 })
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
}
