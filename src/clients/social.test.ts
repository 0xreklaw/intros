import assert from "node:assert/strict"
import { test } from "node:test"
import { followerSample, selectAccounts, shouldReadMore } from "./social"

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

test("mutual-only with no overlap can fall back to following via a second pass", () => {
  const followers = ["a", "b"].map(person)
  const following = ["c", "d", "e"].map(person)
  const mutuals = selectAccounts(followers, following, true, 200)
  assert.equal(mutuals.length, 0)
  const fallback = selectAccounts(followers, following, false, 200).filter(
    (link) => link.type === "mutual" || link.type === "following"
  )
  assert.deepEqual(
    fallback.map((link) => link.account.id),
    ["c", "d", "e"]
  )
})

test("one page of followers against a huge total is a sample, so following is kept", () => {
  assert.equal(
    followerSample({ have: 0, page: 45, next: null, total: 120_000 }),
    true
  )
  assert.equal(
    followerSample({ have: 45, page: 10, next: null, total: 55 }),
    false
  )
  assert.equal(
    followerSample({ have: 0, page: 45, next: "more", total: 120_000 }),
    false
  )

  const followers = ["a", "b"].map(person)
  const following = ["b", "c", "d"].map(person)
  const kept = selectAccounts(followers, following, false, 200)
  assert.deepEqual(
    kept.map((link) => [link.account.id, link.type]),
    [
      ["a", "follower"],
      ["b", "mutual"],
      ["c", "following"],
      ["d", "following"],
    ]
  )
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
