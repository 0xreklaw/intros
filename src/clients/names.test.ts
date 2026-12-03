import assert from "node:assert/strict"
import { test } from "node:test"
import { pickPersonHit, sameCompany, type PersonHit } from "./names"

const eddie: PersonHit = {
  name: "Eddie Maalouf",
  title: "Founder & CEO",
  company: "Hire Properly",
  linkedin: "https://linkedin.com/in/eddie-maalouf",
}
const eddieDubai: PersonHit = {
  name: "Eddie Maalouf",
  title: "Co-Founder",
  company: "Wrap Interior",
  linkedin: "https://linkedin.com/in/eddiemaalouf",
}
const other: PersonHit = {
  name: "Eddie A. Maalouf",
  title: "Technician",
  company: "California Governor's Office of Emergency Services",
  linkedin: "https://linkedin.com/in/emaalouf",
}
const bad: PersonHit = {
  name: "Eddie Maalouf",
  title: "Founder",
  company: "BAD Marketing",
  linkedin: "https://linkedin.com/in/eddie-maalouf",
}

test("company names match aside from case and a legal suffix", () => {
  assert.equal(sameCompany("BAD Marketing", "Bad Marketing"), true)
  assert.equal(sameCompany("Bad Marketing Inc.", "BAD Marketing"), true)
  assert.equal(sameCompany("BAD Marketing", "Hire Properly"), false)
})

test("an exact name is kept ahead of a middle initial", () => {
  const hit = pickPersonHit("Eddie Maalouf", [other, eddie])
  assert.equal(hit?.company, "Hire Properly")
})

test("the first exact row is the current company when nothing else decides", () => {
  const hit = pickPersonHit("Eddie Maalouf", [eddie, eddieDubai, other])
  assert.equal(hit?.linkedin, eddie.linkedin)
})

test("a company hint picks that company", () => {
  const hit = pickPersonHit("Eddie Maalouf", [eddie, bad], {
    company: "bad marketing",
  })
  assert.equal(hit?.company, "BAD Marketing")
})

test("an existing client company wins a tie", () => {
  const hit = pickPersonHit("Eddie Maalouf", [eddie, bad], {
    knownCompanies: ["Bad Marketing"],
  })
  assert.equal(hit?.company, "BAD Marketing")
})

test("a different person is not a match", () => {
  assert.equal(pickPersonHit("Jordan Ross", [eddie, other]), null)
})

test("a single name is not matched loosely", () => {
  assert.equal(
    pickPersonHit("Eddie", [
      { name: "Eddie Maalouf", title: null, company: "Acme", linkedin: null },
    ]),
    null
  )
})
