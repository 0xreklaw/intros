import assert from "node:assert/strict"
import { test } from "node:test"
import {
  emailsFrom,
  phonesFrom,
  socialsFromProfile,
  storedContacts,
} from "./contacts"

test("reads emails and phones only from fields that name them", () => {
  const body = {
    output: {
      email: "ada@acme.com",
      emails: ["ada@acme.com", "not-an-email"],
      phone: "+1 415 555 0100",
      note: "call 4155550199 or ada@other.com",
    },
  }
  assert.deepEqual(emailsFrom(body), ["ada@acme.com"])
  assert.deepEqual(phonesFrom(body), ["+1 415 555 0100"])
})

test("reads social profile URLs from a LinkedIn payload", () => {
  const links = socialsFromProfile({
    raw: {
      twitter: "https://twitter.com/ada",
      websites: ["https://instagram.com/ada", "https://acme.com"],
    },
  })
  assert.deepEqual(links.map((link) => link.platform).sort(), [
    "instagram",
    "x",
  ])
})

test("reads contacts saved on the person", () => {
  assert.deepEqual(
    storedContacts({
      contacts: { emails: ["Ada@Acme.com"], phones: ["+14155550100"] },
    }),
    { emails: ["ada@acme.com"], phones: ["+14155550100"] }
  )
  assert.deepEqual(storedContacts(null), { emails: [], phones: [] })
})
