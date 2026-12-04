import assert from "node:assert/strict"
import { test } from "node:test"
import type { ProspectFacts } from "./brief"
import {
  cleanAbout,
  employeeNotOwner,
  gateScore,
  inferProduct,
  onlyPastFounder,
  productFromReason,
} from "./gate"
import type { SearchBrief } from "./search-brief"

const brief: SearchBrief = {
  summary: "Businesses that sell their own products",
  offer: "Payments and storefronts",
  products: [
    {
      name: "Payments",
      buyer: "Businesses selling their own products",
      signals: [],
    },
    {
      name: "Storefronts",
      buyer: "Creators and entrepreneurs",
      signals: ["paid community", "newsletter"],
    },
    {
      name: "Invoicing",
      buyer: "Agencies",
      signals: ["agency", "client work"],
    },
  ],
  mustHave: [],
  plus: [],
  rulesOut: [],
  whenUnknown: "",
}

const facts = (over: Partial<ProspectFacts> = {}): ProspectFacts => ({
  name: "Ada",
  title: "Founder",
  company: "Acme Co",
  industry: null,
  location: null,
  headline: "Founder at Acme Co",
  about: "We sell project management software to agencies.",
  experience: [],
  skills: [],
  ...over,
})

test("a strong score needs a business, what they sell, and a catalog product", () => {
  const ok = gateScore(
    {
      score: 80,
      confidence: "high",
      reason: "Acme Co sells project software and needs Payments.",
      business: "Acme Co",
      sells: "project management software",
      product: "Payments",
    },
    facts(),
    brief
  )
  assert.equal(ok.score, 80)
  assert.equal(ok.product, "Payments")
  assert.equal(ok.business, "Acme Co")
})

test("missing sells caps at 40", () => {
  const noSells = gateScore(
    {
      score: 90,
      confidence: "high",
      reason: "Founder needing Payments.",
      business: "Acme Co",
      product: "Payments",
    },
    facts({
      about: null,
      headline: "Founder",
      title: "Founder",
      company: "Acme Co",
    }),
    brief
  )
  assert.equal(noSells.score, 40)
})

test("product is inferred from an agency bio when the model leaves it blank", () => {
  const out = gateScore(
    {
      score: 40,
      confidence: "low",
      reason:
        "Missing clear indication of selling their own product or service.",
      business: "Nu Reach Media",
      sells: "Full-stack growth partner",
    },
    facts({
      title: null,
      company: null,
      headline: null,
      about: "Founder - Nu Reach Media (Full-stack growth partner)",
    }),
    brief
  )
  assert.ok(out.score >= 70)
  assert.equal(out.product, "Invoicing")
  assert.match(out.reason, /Invoicing|Nu Reach/i)
})

test("a hedged reason is rewritten when the facts are clear", () => {
  const out = gateScore(
    {
      score: 80,
      confidence: "high",
      reason: "Acme Co likely needs Payments for their products.",
      business: "Acme Co",
      sells: "software",
      product: "Payments",
    },
    facts(),
    brief
  )
  assert.equal(out.score, 80)
  assert.ok(!/likely/i.test(out.reason))
  assert.match(out.reason, /Payments/)
})

test("a closer without their own venture is capped", () => {
  const out = gateScore(
    {
      score: 80,
      confidence: "high",
      reason: "High-ticket closer needing Financing.",
      product: "Payments",
    },
    facts({
      title: "High-Ticket Closer | $1.6M Collected",
      company: null,
      about: "I close high-ticket offers for other teams.",
      headline: "High-Ticket Closer",
    }),
    brief
  )
  assert.equal(out.score, 40)
})

test("an ex-founder now elsewhere is capped", () => {
  assert.equal(
    onlyPastFounder(
      facts({
        title: null,
        company: null,
        headline: null,
        about: "ex-CEO, Co-founder at OldCo. Now at Adobe.",
      })
    ),
    true
  )
})

test("wall text is dropped from about", () => {
  assert.equal(
    cleanAbout(
      "you agree to LinkedIn's User Agreement, Privacy Policy, and Cookie Policy. Join to view profile"
    ),
    null
  )
  assert.equal(cleanAbout("We sell courses."), "We sell courses.")
})

test("productFromReason and inferProduct pick catalog names", () => {
  assert.equal(
    productFromReason("Needs Storefronts for memberships.", brief),
    "Storefronts"
  )
  assert.equal(
    inferProduct("7-figure agency for clients", null, brief),
    "Invoicing"
  )
  assert.equal(
    inferProduct("paid newsletter community", null, brief),
    "Storefronts"
  )
})

test("employeeNotOwner leaves founders alone", () => {
  assert.equal(employeeNotOwner(facts()), false)
  assert.equal(
    employeeNotOwner(
      facts({
        title: "Virtual Assistant for coaches",
        company: null,
        about: null,
        headline: "VA",
      })
    ),
    true
  )
})
