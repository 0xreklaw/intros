import assert from "node:assert/strict"
import { test } from "node:test"
import { shouldScheduleScore } from "./schedule"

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
