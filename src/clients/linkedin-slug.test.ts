import assert from "node:assert/strict"
import { test } from "node:test"
import { linkedinSlug } from "./service"

test("a LinkedIn slug is read from a url or from the slug itself", () => {
  assert.equal(linkedinSlug("https://linkedin.com/in/jane-doe/"), "jane-doe")
  assert.equal(
    linkedinSlug("https://www.linkedin.com/in/Jane-Doe?trk=public"),
    "jane-doe"
  )
  assert.equal(linkedinSlug("linkedin.com/in/jane-doe"), "jane-doe")
  assert.equal(linkedinSlug("uk.linkedin.com/in/jane-doe"), "jane-doe")
  assert.equal(linkedinSlug("daniel-iles-vc"), "daniel-iles-vc")
  assert.equal(linkedinSlug("@daniel-iles-vc"), "daniel-iles-vc")
  assert.equal(linkedinSlug("https://linkedin.com"), null)
  assert.equal(linkedinSlug(""), null)
})
