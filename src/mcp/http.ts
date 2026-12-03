import { createMcpHandler } from "@modelcontextprotocol/server"
import { createIntrosServer } from "./server"

/**
 * Streamable HTTP for hosted agents (ChatGPT, Cursor over a URL, Claude).
 * One fresh server per request, so any instance can answer. `responseMode:
 * "json"` returns one body and closes the connection; an open SSE stream
 * confuses some clients and proxies.
 */
export const mcpHandler = createMcpHandler(() => createIntrosServer(), {
  responseMode: "json",
})

export const MCP_CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID",
}

export function withCors(response: Response): Response {
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(MCP_CORS)) headers.set(key, value)
  headers.set("cache-control", "no-store")
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/** Drop the URL secret before the handler sees the request, so it cannot echo it. */
export function withoutSecret(req: Request): Request {
  const url = new URL(req.url)
  if (url.pathname === "/mcp" && !url.searchParams.has("token")) return req
  url.pathname = "/mcp"
  url.searchParams.delete("token")
  return new Request(url, req)
}
