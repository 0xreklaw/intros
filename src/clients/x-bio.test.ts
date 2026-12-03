import assert from "node:assert/strict"
import { test } from "node:test"
import { xProfileBio } from "./x-bio"

test("an X bio keeps the expanded website beside the short bio", () => {
  assert.equal(
    xProfileBio({
      description: "Founder @ https://t.co/mgmNE8vuHC",
      entities: {
        description: {
          urls: [
            {
              url: "https://t.co/mgmNE8vuHC",
              expanded_url: "https://acme.example",
            },
          ],
        },
        url: { urls: [{ expanded_url: "https://shop.acme.example" }] },
      },
    }),
    "Founder @ https://t.co/mgmNE8vuHC https://acme.example https://shop.acme.example"
  )
})
