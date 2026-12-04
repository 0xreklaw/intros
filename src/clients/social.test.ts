import assert from "node:assert/strict"
import { test } from "node:test"
import {
  followerSample,
  parseInstagram,
  selectAccounts,
  shouldReadMore,
} from "./social"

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

test("instagram v3 pages use the user id and the next cursor", () => {
  const page = parseInstagram({
    data: {
      users: [
        { pk: "99", username: "Ada", full_name: "Ada Lovelace" },
        { pk: "100", username: "no-name" },
      ],
      next_max_id: "cursor-2",
    },
  })
  assert.deepEqual(
    page.accounts.map((account) => [account.id, account.handle, account.name]),
    [
      ["99", "ada", "Ada Lovelace"],
      ["100", "no-name", "no-name"],
    ]
  )
  assert.equal(page.next, "cursor-2")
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
