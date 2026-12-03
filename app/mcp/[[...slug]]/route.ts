import { MCP_CORS, mcpHandler, withCors, withoutSecret } from "@/src/mcp/http"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

async function handle(req: Request) {
  return withCors(await mcpHandler.fetch(withoutSecret(req)))
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: MCP_CORS })
}

export { handle as GET, handle as POST, handle as DELETE }
