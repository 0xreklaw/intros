import { headers } from "next/headers"

/** The public origin of this request, for links agents can open. */
export async function publicOrigin(): Promise<string> {
  const h = await headers()
  const host = h.get("x-forwarded-host") ?? h.get("host")
  if (!host) return "http://127.0.0.1:3000"
  const proto =
    h.get("x-forwarded-proto") ??
    (host.startsWith("localhost") || host.startsWith("127.0.0.1")
      ? "http"
      : "https")
  return `${proto}://${host}`
}
