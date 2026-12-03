import { NextResponse, type NextRequest } from "next/server"
import { env } from "@/src/config"
import {
  mcpGate,
  parseMcpPath,
  secretFromAuthorization,
  secretsMatch,
} from "@/src/mcp/auth"

/**
 * Puts the whole app behind one password. Browsers send basic auth (any username).
 * Agents send `Authorization: Bearer` with the same password. The app spends money
 * on every search, so it is not served in production until APP_PASSWORD is set.
 * `/api/health` stays open for uptime checks. `/mcp` also accepts the password in
 * the URL, for clients that cannot set a header.
 */

function denied(status: number, message: string) {
  const headers = new Headers()
  if (status === 401) {
    headers.append(
      "www-authenticate",
      'Basic realm="Intros", charset="UTF-8"'
    )
    headers.append("www-authenticate", 'Bearer realm="Intros"')
  }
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
    if (!gate.ok) return denied(gate.status, gate.message)
    return NextResponse.next()
  }

  const expected = env.APP_PASSWORD
  if (!expected) {
    if (process.env.NODE_ENV !== "production") return NextResponse.next()
    return denied(503, "Set APP_PASSWORD to start the app.")
  }

  const given = secretFromAuthorization(req.headers.get("authorization"))
  if (given !== null && secretsMatch(given, expected)) return NextResponse.next()

  return denied(401, "Password required.")
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
}
