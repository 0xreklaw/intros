import assert from "node:assert/strict"
import { test } from "node:test"
import { scoreAction } from "./progress"

test("a pass that leaves people unread keeps going", () => {
  assert.equal(
    scoreAction({
      error: null,
      pending: 800,
      previousPending: 1000,
      reviewPending: false,
      reviewing: false,
    }),
    "score"
  )
})

test("the first pass is not treated as stuck", () => {
  assert.equal(
    scoreAction({
      error: null,
      pending: 1000,
      previousPending: null,
      reviewPending: false,
      reviewing: false,
    }),
    "score"
  )
})

test("a pass that scores nobody stops", () => {
  assert.equal(
    scoreAction({
      error: null,
      pending: 40,
      previousPending: 40,
      reviewPending: false,
      reviewing: false,
    }),
    "stuck"
  )
})

test("everyone rated and not yet reviewed goes to review once", () => {
  assert.equal(
    scoreAction({
      error: null,
      pending: 0,
      previousPending: 20,
      reviewPending: true,
      reviewing: false,
    }),
    "review"
  )
  assert.equal(
    scoreAction({
      error: null,
      pending: 0,
      previousPending: 0,
      reviewPending: false,
      reviewing: true,
    }),
    "done"
  )
})

test("a model error stops the job", () => {
  assert.equal(
    scoreAction({
      error: "rate limit",
      pending: 10,
      previousPending: 30,
      reviewPending: false,
      reviewing: false,
    }),
    "failed"
  )
})
