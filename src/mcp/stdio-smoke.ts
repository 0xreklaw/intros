/**
 * Keeps stdin open between messages, like Cursor does. Run with:
 * npx tsx src/mcp/stdio-smoke.ts
 */
import { spawn } from "node:child_process"

const child = spawn(
  process.execPath,
  ["--import", "tsx", "src/scripts/mcp.ts"],
  {
    cwd: process.cwd(),
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
  }
)

let stdout = ""
const pending: ((line: string) => void)[] = []

child.stdout.setEncoding("utf8")
child.stdout.on("data", (chunk: string) => {
  stdout += chunk
  for (;;) {
    const nl = stdout.indexOf("\n")
    if (nl < 0) break
    const line = stdout.slice(0, nl).trim()
    stdout = stdout.slice(nl + 1)
    if (!line) continue
    const wait = pending.shift()
    if (wait) wait(line)
    else throw new Error(`unexpected stdout: ${line}`)
  }
})

let stderr = ""
child.stderr.setEncoding("utf8")
child.stderr.on("data", (chunk: string) => {
  stderr += chunk
})

function send(msg: unknown) {
  child.stdin.write(`${JSON.stringify(msg)}\n`)
}

function read(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timeout waiting for MCP reply\n${stderr}`)),
      20_000
    )
    pending.push((line) => {
      clearTimeout(timer)
      resolve(JSON.parse(line))
    })
  })
}

async function main() {
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "stdio-smoke", version: "0" },
    },
  })
  const init = (await read()) as {
    result?: { serverInfo?: { name?: string } }
    error?: unknown
  }
  if (init.error || init.result?.serverInfo?.name !== "intros") {
    throw new Error(`initialize failed: ${JSON.stringify(init)}`)
  }

  send({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  })

  send({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "list_clients", arguments: {} },
  })
  const listed = (await read()) as {
    result?: {
      isError?: boolean
      structuredContent?: { clients?: unknown[] }
      content?: { text?: string }[]
    }
    error?: unknown
  }
  if (listed.error || listed.result?.isError) {
    throw new Error(`list_clients failed: ${JSON.stringify(listed)}\n${stderr}`)
  }
  const clients = listed.result?.structuredContent?.clients
  if (!Array.isArray(clients)) {
    throw new Error(`list_clients missing clients: ${JSON.stringify(listed)}`)
  }

  send({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "get_settings", arguments: {} },
  })
  const settings = (await read()) as {
    result?: {
      isError?: boolean
      structuredContent?: { countries?: { blocked?: string[] } }
    }
    error?: unknown
  }
  if (settings.error || settings.result?.isError) {
    throw new Error(
      `get_settings failed: ${JSON.stringify(settings)}\n${stderr}`
    )
  }
  const blocked = settings.result?.structuredContent?.countries?.blocked
  if (!Array.isArray(blocked) || !blocked.includes("IN")) {
    throw new Error(`blocked countries missing IN: ${JSON.stringify(settings)}`)
  }

  console.log(
    JSON.stringify({
      ok: true,
      clients: clients.length,
      blocked: blocked.length,
      stderr: stderr.trim() || null,
    })
  )
  child.stdin.end()
  await new Promise<void>((resolve) => child.on("exit", () => resolve()))
}

main().catch((err) => {
  console.error(err)
  child.kill("SIGTERM")
  process.exit(1)
})
