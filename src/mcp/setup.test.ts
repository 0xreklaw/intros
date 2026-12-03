import assert from "node:assert/strict"
import { test } from "node:test"
import { chatgptPrompt, claudePrompt, cursorPrompt, mcpUrl } from "./setup"

test("the ChatGPT URL carries the password when one is set", () => {
  assert.equal(
    mcpUrl({ origin: "https://intros.example", password: "s3cret" }),
    "https://intros.example/mcp?token=s3cret"
  )
  assert.equal(
    mcpUrl({ origin: "http://127.0.0.1:3000", password: "" }),
    "http://127.0.0.1:3000/mcp"
  )
})

test("each prompt names the server and asks the agent to finish setup", () => {
  const setup = {
    origin: "https://intros.example",
    password: "pass&word",
  }
  for (const text of [
    cursorPrompt(setup),
    chatgptPrompt(setup),
    claudePrompt(setup),
  ]) {
    assert.match(text, /list_clients/)
    assert.match(text, /find_intros/)
    assert.match(text, /intros\.example/)
  }
  assert.match(cursorPrompt(setup), /Bearer pass&word/)
  assert.match(cursorPrompt(setup), /\.cursor\/mcp\.json/)
  assert.match(chatgptPrompt(setup), /token=pass%26word/)
  assert.match(chatgptPrompt(setup), /No authentication/)
  assert.match(claudePrompt(setup), /\.mcp\.json/)
})
