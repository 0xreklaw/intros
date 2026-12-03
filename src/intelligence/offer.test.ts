import assert from "node:assert/strict"
import { test } from "node:test"
import { scoredQuery, searchLabel } from "./offer"
import { briefText, parseBrief } from "./search-brief"

test("signals and a focus are added under the offer, and neither is required", () => {
  assert.equal(
    scoredQuery("Payments for new businesses", null, null),
    "Payments for new businesses"
  )
  assert.equal(
    scoredQuery(
      "Payments for new businesses",
      " New founder  10/10 ",
      " agencies "
    ),
    "Payments for new businesses\n\nSignals to watch for:\nNew founder  10/10\n\nFocus on: agencies"
  )
})

test("the label is the typed focus, else the brief summary", () => {
  assert.equal(searchLabel("agencies", "Anyone online"), "agencies")
  assert.equal(
    searchLabel(null, "New online businesses"),
    "New online businesses"
  )
  assert.equal(searchLabel("  ", null), "People who would buy what you sell")
})

test("a product brief survives parsing and an older brief still reads", () => {
  const parsed = parseBrief(
    JSON.stringify({
      summary: "People who need a way to take or send money",
      offer: "Payments, payouts and invoicing",
      products: [
        {
          name: "Payments",
          buyer: "A new online business",
          signals: ["Just started a company"],
        },
        { name: "" },
      ],
      mustHave: [],
      plus: ["The business is new"],
      rulesOut: ["No venture of their own"],
      whenUnknown: "A middling score when the role could go either way",
    })
  )
  assert.equal(parsed?.products?.length, 1)
  assert.match(briefText(parsed!), /Payments: A new online business/)
  assert.match(briefText(parsed!), /Just started a company/)

  const older = parseBrief(
    JSON.stringify({
      summary: "Owners of small agencies",
      mustHave: ["owns the business"],
      plus: [],
      rulesOut: [],
      whenUnknown: "",
    })
  )
  assert.equal(older?.products?.length, 0)
  assert.equal(older?.offer, "")
  assert.match(briefText(older!), /Owners of small agencies/)
})
