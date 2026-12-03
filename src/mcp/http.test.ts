import assert from "node:assert/strict"
import { test } from "node:test"
import { mcpHandler, withoutSecret } from "./http"

const headers = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
}

async function post(method: string, id: number) {
  const req = new Request("http://127.0.0.1/mcp?token=secret", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params:
        method === "initialize"
          ? {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "test", version: "0" },
            }
          : {},
    }),
  })
  const res = await mcpHandler.fetch(withoutSecret(req))
  const text = await res.text()
  return { status: res.status, text }
}

test("the HTTP endpoint lists the Intros tools", async () => {
  const init = await post("initialize", 1)
  assert.equal(init.status, 200, init.text)
  assert.match(init.text, /intros/)

  const tools = await post("tools/list", 2)
  assert.equal(tools.status, 200, tools.text)
  for (const name of [
    "list_clients",
    "add_client",
    "delete_client",
    "add_people",
    "import_network",
    "find_intros",
    "delete_person",
    "enrich_people",
    "get_settings",
    "update_settings",
  ]) {
    assert.match(tools.text, new RegExp(`"name":"${name}"|"name": "${name}"`))
  }
  assert.match(tools.text, /watch does not start work|watch only reports/i)
})

test("the URL token is removed before the handler sees the request", () => {
  const req = withoutSecret(
    new Request("http://127.0.0.1/mcp/secret?token=secret&x=1")
  )
  const url = new URL(req.url)
  assert.equal(url.pathname, "/mcp")
  assert.equal(url.searchParams.get("token"), null)
  assert.equal(url.searchParams.get("x"), "1")
})
