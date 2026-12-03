import assert from "node:assert/strict"
import { test } from "node:test"
import { selectAccounts, shouldReadMore } from "./social"

const person = (id: string) => ({ id })

test("each network keeps its own cap, and mutuals are what count when asked", () => {
  const followers = ["a", "b", "c", "d"].map(person)
  const following = ["c", "d", "e"].map(person)

  const mutuals = selectAccounts(followers, following, true, 1)
  assert.deepEqual(
    mutuals.map((link) => link.account.id),
    ["c"]
  )

  const anyone = selectAccounts(followers, following, false, 200)
  assert.deepEqual(
    anyone.map((link) => link.account.id),
    ["a", "b", "c", "d", "e"]
  )
  assert.equal(selectAccounts(followers, following, false, 2).length, 2)
})

test("a network keeps reading until its own cap is full", () => {
  assert.equal(
    shouldReadMore({
      kept: 7,
      limit: 200,
      open: true,
      pages: 1,
      maxPages: 30,
    }),
    true
  )
  assert.equal(
    shouldReadMore({
      kept: 200,
      limit: 200,
      open: true,
      pages: 1,
      maxPages: 30,
    }),
    false
  )
  assert.equal(
    shouldReadMore({
      kept: 0,
      limit: 200,
      open: false,
      pages: 0,
      maxPages: 30,
    }),
    false
  )
})
