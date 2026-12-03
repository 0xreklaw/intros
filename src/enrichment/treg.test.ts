import assert from "node:assert/strict"
import { test } from "node:test"
import {
  runTregAttempts,
  tregBackoffMs,
  tregShouldRetry,
  tregShouldRetryMessage,
  type TregCallResult,
} from "./treg"

const result = (
  status: number,
  error: string | null,
  ok = false
): TregCallResult => ({
  ok,
  status,
  body: ok ? {} : null,
  callId: null,
  costMicro: 0,
  servedBy: null,
  error,
})

test("a timeout, a saturated pool, and an upstream retry are sent again", () => {
  assert.equal(
    tregShouldRetry(
      0,
      "treg unreachable: The operation was aborted due to timeout"
    ),
    true
  )
  assert.equal(
    tregShouldRetry(503, "treg 503: database pool is saturated"),
    true
  )
  assert.equal(tregShouldRetry(429, "treg 429: slow down"), true)
  assert.equal(
    tregShouldRetry(
      400,
      'treg 400: {"message":"Request failed. Please retry."}'
    ),
    true
  )
})

test("a bad request and a missing key are not sent again", () => {
  assert.equal(tregShouldRetry(400, "treg 400: unknown user"), false)
  assert.equal(tregShouldRetry(402, "treg 402: over the cost ceiling"), false)
  assert.equal(
    tregShouldRetry(
      0,
      "treg is not configured. Set TREG_API_KEY in .env and restart the server."
    ),
    false
  )
})

test("an import is retried only when its message says treg dropped the call", () => {
  assert.equal(
    tregShouldRetryMessage(
      "Shelby Haas: LinkedIn: treg unreachable: The operation was aborted due to timeout"
    ),
    true
  )
  assert.equal(
    tregShouldRetryMessage(
      'Instagram: treg 400: {"message":"Request failed. Please retry."}'
    ),
    true
  )
  assert.equal(tregShouldRetryMessage("Instagram: 0 mutual follows."), false)
  assert.equal(tregShouldRetryMessage(null), false)
})

test("a saturated pool waits longer than a timeout", () => {
  assert.equal(tregBackoffMs(503, 0), 5_000)
  assert.equal(tregBackoffMs(0, 0), 3_000)
  assert.equal(tregBackoffMs(503, 1), 15_000)
})

test("a dropped call is sent again, and a permanent error stops", async () => {
  const sent: number[] = []
  const pauses: number[] = []
  const recovered = await runTregAttempts(
    async () => {
      sent.push(sent.length)
      return sent.length < 2
        ? result(503, "treg 503: pool is saturated")
        : result(200, null, true)
    },
    async (ms) => {
      pauses.push(ms)
    }
  )
  assert.equal(recovered.ok, true)
  assert.deepEqual(sent, [0, 1])
  assert.deepEqual(pauses, [5_000])

  let calls = 0
  const rejected = await runTregAttempts(
    async () => {
      calls += 1
      return result(400, "treg 400: unknown user")
    },
    async () => {}
  )
  assert.equal(rejected.ok, false)
  assert.equal(calls, 1)
})
