import assert from "node:assert/strict"
import { test } from "node:test"
import {
  parseLinkedinProfile,
  profileDigest,
  profileIsUseful,
} from "./enrich-people"

const body = {
  output: {
    headline: "Founder at BAD Marketing",
    about: "I run a growth agency for DTC brands.",
    location: "Austin, Texas",
  },
  raw: {
    jobTitle: "Founder & CEO",
    companyName: "BAD Marketing",
    industry: "Marketing Services",
    experiences: [
      { name: "BAD Marketing", jobTitle: "Founder & CEO" },
      { name: "Acme", jobTitle: "Head of Growth" },
    ],
    skills: [{ name: "SEO" }, { name: "Paid social" }],
  },
}

test("reads title, company, industry and context from a treg profile", () => {
  const p = parseLinkedinProfile(body)!
  assert.equal(p.title, "Founder & CEO")
  assert.equal(p.company, "BAD Marketing")
  assert.equal(p.industry, "Marketing Services")
  assert.equal(p.experience.length, 2)
  assert.deepEqual(p.skills, ["SEO", "Paid social"])
})

test("reads current_company from the live raw.rows shape", () => {
  const p = parseLinkedinProfile({
    output: {
      headline: "Founder @ brandly",
      about: "Feel free to reach out for a chat!",
      location: "London",
    },
    raw: {
      rows: [
        {
          about: "Feel free to reach out for a chat!",
          current_company: "brandly",
          headline: "Founder @ brandly",
          location: "London",
          name: "Joel Manconi",
        },
      ],
    },
  })!
  assert.equal(p.company, "brandly")
  assert.equal(p.headline, "Founder @ brandly")
  assert.ok(profileIsUseful(p))
})

test("a company in the headline is used when current_company is empty", () => {
  const p = parseLinkedinProfile({
    output: { headline: "Co-Founder | Enhancd", about: "We improve photos." },
    raw: {
      rows: [{ current_company: null, headline: "Co-Founder | Enhancd" }],
    },
  })!
  assert.equal(p.company, "Enhancd")
})

test("login-wall about text is dropped", () => {
  const p = parseLinkedinProfile({
    output: {
      headline: "Founder",
      about:
        "you agree to LinkedIn's User Agreement, Privacy Policy, and Cookie Policy. Join to view profile",
    },
    raw: { rows: [{ current_company: "Acme" }] },
  })!
  assert.equal(p.about, null)
  assert.equal(p.company, "Acme")
})

test("the digest leads with the headline and stays short", () => {
  const digest = profileDigest(parseLinkedinProfile(body)!)
  assert.match(digest, /^Founder at BAD Marketing\nAbout:/)
  assert.match(
    digest,
    /Experience: Founder & CEO at BAD Marketing; Head of Growth at Acme/
  )
  assert.ok(digest.length <= 1200)
})

test("an empty response is not a profile", () => {
  assert.equal(parseLinkedinProfile({}), null)
  assert.equal(parseLinkedinProfile(null), null)
})
