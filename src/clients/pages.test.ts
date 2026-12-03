import assert from "node:assert/strict"
import { test } from "node:test"
import { isPrivateAddress, linksIn, pageAllowed, pageText } from "./pages"

test("links in a bio keep the address and drop the trailing punctuation", () => {
  assert.deepEqual(
    linksIn("Founder @ https://t.co/mgmNE8vuHC & https://t.co/HFQyseOlEX."),
    ["https://t.co/mgmNE8vuHC", "https://t.co/HFQyseOlEX"]
  )
})

test("page text drops scripts and keeps the title", () => {
  const page = pageText(
    "<html><head><title>Acme &amp; Co</title><style>p{color:red}</style></head><body><script>secret()</script><h1>Payments</h1><p>Checkout for new businesses.</p></body></html>"
  )
  assert.equal(page.title, "Acme & Co")
  assert.match(page.text, /Payments Checkout for new businesses/)
  assert.doesNotMatch(page.text, /secret/)
})

test("only a link on the person, or another page of a site already opened, can be read", () => {
  const facts = "About: Founder @ https://t.co/mgmNE8vuHC"
  assert.equal(pageAllowed(facts, [], "https://t.co/mgmNE8vuHC"), true)
  assert.equal(pageAllowed(facts, [], "https://other.example/pricing"), false)
  assert.equal(
    pageAllowed(facts, ["acme.example"], "https://acme.example/pricing"),
    true
  )
})

test("a private address is refused", () => {
  assert.equal(isPrivateAddress("127.0.0.1"), true)
  assert.equal(isPrivateAddress("10.1.2.3"), true)
  assert.equal(isPrivateAddress("192.168.1.9"), true)
  assert.equal(isPrivateAddress("169.254.1.1"), true)
  assert.equal(isPrivateAddress("8.8.8.8"), false)
  assert.equal(isPrivateAddress("::1"), true)
})
