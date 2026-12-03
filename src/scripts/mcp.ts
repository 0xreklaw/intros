import { serveStdio } from "@modelcontextprotocol/server/stdio"
import { closeDb } from "../db/client"
import { createIntrosServer } from "../mcp/server"

/**
 * Local MCP server. Cursor starts it from `.cursor/mcp.json`. Speak only JSON
 * on stdout; logs go to stderr, which the host shows as the server log.
 */
const handle = serveStdio(() => {
  const server = createIntrosServer()
  server.server.onclose = () => {
    void closeDb()
  }
  return server
})

let stopping = false
const shutdown = () => {
  if (stopping) return
  stopping = true
  void handle.close().finally(() => closeDb())
}

process.stdin.on("end", shutdown)
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)
