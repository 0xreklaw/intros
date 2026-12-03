import assert from "node:assert/strict"
import { test } from "node:test"
import { shouldRetryImport, shouldScheduleScore } from "./schedule"

test("unread people are queued", () => {
  assert.equal(
    shouldScheduleScore({
      pending: 9,
      reviewPending: false,
      active: false,
      failed: false,
    }),
    true
  )
})

test("a finished rating with matches left to review is queued", () => {
  assert.equal(
    shouldScheduleScore({
      pending: 0,
      reviewPending: true,
      active: false,
      failed: false,
    }),
    true
  )
})

test("an active job is left alone", () => {
  assert.equal(
    shouldScheduleScore({
      pending: 9,
      reviewPending: false,
      active: true,
      failed: false,
    }),
    false
  )
})

test("a failed rating is not retried by the sweep", () => {
  assert.equal(
    shouldScheduleScore({
      pending: 9,
      reviewPending: true,
      active: false,
      failed: true,
    }),
    false
  )
})

test("a dropped import is queued again, and the third failure is left", () => {
  assert.equal(
    shouldRetryImport({
      message:
        "LinkedIn: treg unreachable: The operation was aborted due to timeout",
      recentFailures: 1,
    }),
    true
  )
  assert.equal(
    shouldRetryImport({
      message: "Instagram: 0 mutual follows.",
      recentFailures: 1,
    }),
    false
  )
  assert.equal(
    shouldRetryImport({
      message: "treg 503: database pool is saturated",
      recentFailures: 3,
    }),
    false
  )
})

test("a finished client is not queued again", () => {
  assert.equal(
    shouldScheduleScore({
      pending: 0,
      reviewPending: false,
      active: false,
      failed: false,
    }),
    false
  )
})
