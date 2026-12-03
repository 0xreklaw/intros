import { serveStdio } from "@modelcontextprotocol/server/stdio"
import { closeDb } from "../db/client"
import { createIntrosServer } from "../mcp/server"

/**
 * Local MCP server. Cursor starts it from `.cursor/mcp.json`. Speak only JSON
 * on stdout; logs go to stderr. Keep the DB pool open for the whole session:
 * closing it when a message ends would break the next tool call.
 */
const handle = serveStdio(() => createIntrosServer())

let stopping = false
async function shutdown() {
  if (stopping) return
  stopping = true
  try {
    await handle.close()
  } finally {
    await closeDb()
  }
}

process.stdin.on("end", () => {
  void shutdown()
})
process.on("SIGINT", () => {
  void shutdown()
})
process.on("SIGTERM", () => {
  void shutdown()
})
