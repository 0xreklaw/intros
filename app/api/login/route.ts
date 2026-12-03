import { NextResponse } from "next/server"
import { env } from "@/src/config"
import { secretsMatch } from "@/src/mcp/auth"
import { sessionCookie } from "@/src/web/session"

export const dynamic = "force-dynamic"

/** Checks the password from the page and sets the session cookie. */
export async function POST(req: Request) {
  const expected = env.APP_PASSWORD
  if (!expected) {
    if (process.env.NODE_ENV === "production") {
      return NextResponse.json(
        { error: "Set APP_PASSWORD to start the app." },
        { status: 503 }
      )
    }
    return NextResponse.json({ ok: true })
  }

  let given = ""
  try {
    const body = (await req.json()) as { password?: unknown }
    if (typeof body.password === "string") given = body.password
  } catch {
    given = ""
  }
  if (!given || !secretsMatch(given, expected)) {
    return NextResponse.json({ error: "Wrong password." }, { status: 401 })
  }

  const res = NextResponse.json({ ok: true })
  const cookie = sessionCookie(expected)
  res.cookies.set(cookie.name, cookie.value, cookie.options)
  return res
}
