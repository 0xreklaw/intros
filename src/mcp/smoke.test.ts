import assert from "node:assert/strict"
import { after, test } from "node:test"
import { sql } from "drizzle-orm"
import { mcpHandler, withoutSecret } from "./http"
import { closeDb, db } from "../db/client"
import { chatgptPrompt, claudePrompt, cursorPrompt, mcpUrl } from "./setup"

const PASSWORD = process.env.APP_PASSWORD ?? ""
const ORIGIN = "http://127.0.0.1:3000"

const headers = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
}

function parseBody(text: string): unknown {
  const trimmed = text.trim()
  if (trimmed.startsWith("{")) return JSON.parse(trimmed)
  const dataLine = text.split("\n").find((line) => line.startsWith("data: "))
  const raw = dataLine ? dataLine.slice("data: ".length) : text
  return JSON.parse(raw)
}

async function rpc(
  method: string,
  params: Record<string, unknown>,
  id: number,
  url = `${ORIGIN}/mcp`
) {
  const res = await mcpHandler.fetch(
    withoutSecret(
      new Request(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      })
    )
  )
  const text = await res.text()
  assert.equal(res.status, 200, `${method} status ${res.status}: ${text}`)
  return parseBody(text) as {
    result?: Record<string, unknown>
    error?: { message?: string; code?: number }
  }
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  id: number
) {
  const body = await rpc("tools/call", { name, arguments: args }, id)
  assert.equal(body.error, undefined, JSON.stringify(body.error))
  assert.ok(body.result, `missing result for ${name}`)
  return body.result as {
    isError?: boolean
    content: { type: string; text: string }[]
    structuredContent?: Record<string, unknown>
  }
}

/** Live tool calls need Postgres. Skip them in CI when none is listening. */
let liveDb = false
try {
  await db.execute(sql`select 1`)
  liveDb = true
} catch {
  liveDb = false
}

after(async () => {
  await closeDb()
})

test("initialize advertises Intros tools and instructions", async () => {
  const body = await rpc(
    "initialize",
    {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "smoke", version: "0" },
    },
    1
  )
  assert.equal(body.error, undefined, JSON.stringify(body.error))
  const info = body.result?.serverInfo as { name?: string } | undefined
  assert.equal(info?.name, "intros")
  assert.match(String(body.result?.instructions ?? ""), /list_clients/)
})

test("tools/list exposes every product tool", async () => {
  const body = await rpc("tools/list", {}, 2)
  assert.equal(body.error, undefined, JSON.stringify(body.error))
  const tools = (body.result?.tools ?? []) as { name: string }[]
  const names = new Set(tools.map((t) => t.name))
  for (const name of [
    "list_clients",
    "get_client",
    "add_client",
    "delete_client",
    "add_people",
    "add_employee",
    "import_employees",
    "set_employee_accounts",
    "import_network",
    "import_network_status",
    "find_intros",
    "delete_person",
    "get_person",
    "enrich_people",
    "get_settings",
    "update_settings",
  ]) {
    assert.ok(names.has(name), `missing tool ${name}`)
  }
})

test(
  "list_clients and get_settings read the live workspace",
  { skip: !liveDb },
  async () => {
    const listed = await callTool("list_clients", {}, 3)
    assert.notEqual(listed.isError, true, listed.content[0]?.text)
    const clients = listed.structuredContent?.clients as
      { id: string; name: string }[] | undefined
    assert.ok(Array.isArray(clients))
    assert.ok(clients.length > 0, "expected at least one client in the DB")

    const settings = await callTool("get_settings", {}, 4)
    assert.notEqual(settings.isError, true, settings.content[0]?.text)
    const blocked = (
      settings.structuredContent?.countries as
        { blocked?: string[] } | undefined
    )?.blocked
    assert.ok(Array.isArray(blocked))
    assert.ok(
      blocked.includes("IN"),
      "India should stay on the never-show list"
    )
    assert.ok(blocked.includes("PH"), "Philippines should stay blocked")
    assert.ok(!blocked.includes("NG"), "Africa (Nigeria) must stay visible")
  }
)

test(
  "get_client and find_intros watch mode stay cheap",
  { skip: !liveDb },
  async () => {
    const listed = await callTool("list_clients", {}, 5)
    const clients = listed.structuredContent?.clients as { id: string }[]
    const clientId = clients[0]!.id

    const detail = await callTool("get_client", { clientId }, 6)
    assert.notEqual(detail.isError, true, detail.content[0]?.text)
    assert.ok(detail.structuredContent?.client)

    const search = await callTool(
      "find_intros",
      { clientId, score: false, review: false, watch: true },
      7
    )
    assert.notEqual(search.isError, true, search.content[0]?.text)
    assert.equal(typeof search.structuredContent?.query, "string")
    assert.ok(Array.isArray(search.structuredContent?.results))
  }
)

test("bad ids fail cleanly instead of crashing the server", async () => {
  const result = await callTool("get_client", { clientId: "not-a-uuid" }, 8)
  assert.equal(result.isError, true)
  assert.match(result.content[0]?.text ?? "", /invalid|uuid|client/i)
})

test("setup prompts match the live auth shapes", () => {
  const setup = { origin: ORIGIN, password: PASSWORD || "demo" }
  assert.equal(
    mcpUrl(setup),
    `${ORIGIN}/mcp?token=${encodeURIComponent(setup.password)}`
  )
  assert.match(cursorPrompt(setup), /Authorization/)
  assert.match(cursorPrompt(setup), /Bearer/)
  assert.match(chatgptPrompt(setup), /No authentication/)
  assert.match(chatgptPrompt(setup), /token=/)
  assert.match(claudePrompt(setup), /"type": "http"/)
})
