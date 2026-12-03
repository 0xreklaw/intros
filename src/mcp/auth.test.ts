import assert from "node:assert/strict"
import { test } from "node:test"
import { mcpGate, parseMcpPath, secretFromAuthorization } from "./auth"

const open = {
  password: undefined as string | undefined,
  production: false,
  authorization: null,
  pathOk: true,
  host: "localhost:3000",
  origin: null,
}

test("local MCP is open when no password is set", () => {
  assert.deepEqual(mcpGate(open), { ok: true })
})

test("production refuses to serve MCP until a password is set", () => {
  const result = mcpGate({ ...open, production: true })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.status, 503)
})

test("a public host cannot use the passwordless local endpoint", () => {
  const result = mcpGate({ ...open, host: "intros.example" })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.status, 403)
})

test("a browser on another origin cannot call the passwordless endpoint", () => {
  const result = mcpGate({
    ...open,
    origin: "https://evil.example",
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.status, 403)
})

test("bearer, basic auth, and the URL token all match the app password", () => {
  const password = "correct horse"
  const base = { ...open, password, production: true }
  assert.equal(
    mcpGate({
      ...base,
      authorization: `Bearer ${password}`,
    }).ok,
    true
  )
  const basic = Buffer.from(`anyone:${password}`).toString("base64")
  assert.equal(
    mcpGate({ ...base, authorization: `Basic ${basic}` }).ok,
    true
  )
  assert.equal(mcpGate({ ...base, queryToken: password }).ok, true)
  assert.equal(mcpGate({ ...base, pathToken: password }).ok, true)
  assert.equal(mcpGate({ ...base, queryToken: "nope" }).ok, false)
})

test("the token can sit in the path as one segment", () => {
  assert.deepEqual(parseMcpPath("/mcp"), { isMcp: true, pathOk: true })
  assert.deepEqual(parseMcpPath("/mcp/"), { isMcp: true, pathOk: true })
  assert.deepEqual(parseMcpPath("/mcp/s3cret"), {
    isMcp: true,
    pathOk: true,
    pathToken: "s3cret",
  })
  assert.equal(parseMcpPath("/mcp/a/b").pathOk, false)
  assert.equal(parseMcpPath("/api/clients").isMcp, false)
})

test("authorization parsing ignores a scheme it does not know", () => {
  assert.equal(secretFromAuthorization(null), null)
  assert.equal(secretFromAuthorization("Bearer tok"), "tok")
  assert.equal(secretFromAuthorization("Bearer "), null)
  assert.equal(
    secretFromAuthorization(
      `Basic ${Buffer.from("ada:secret").toString("base64")}`
    ),
    "secret"
  )
})
