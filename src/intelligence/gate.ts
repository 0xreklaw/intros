/**
 * Cap a model score when the facts or the reason do not support a strong match.
 * The prompt already asks for a business, what it sells, and a product above 40;
 * the model often ignores that. This is the rule that is enforced.
 */

import type { ProspectFacts } from "./brief"
import { experienceStanding } from "./brief"
import type { SearchBrief } from "./search-brief"

export interface FitFields {
  /** 0 to 100. */
  score: number
  confidence: "high" | "low"
  reason: string
  /** The current venture, when known. */
  business: string | null
  /** What that venture sells, taken from a fact. */
  sells: string | null
  /** One product from the offer brief. */
  product: string | null
}

const CAP = 40
const MISSING = "We can't tell what they sell."

const HEDGE =
  /\b(likely|may|might|perhaps|possibly|probably|suggests|indicating a potential)\b/i

/** Someone who clearly works for others rather than running the venture. */
const EMPLOYEE_ROLE =
  /\b(closer|virtual assistant|\bva\b|associate|intern|assistant)\b/i

const OWNER_ROLE =
  /\b(founder|co-?founder|ceo|owner|co-?owner|sole proprietor|running my|i (?:run|own|built)|partner at|building @)\b/i

/** LinkedIn login or cookie wall text, not a real about. */
export function isWallText(value: string | null | undefined): boolean {
  if (!value) return false
  return /user agreement|join to view profile|sign in to view|cookie policy|agree to linkedin/i.test(
    value
  )
}

/** Strip wall text from about / summary fields before scoring or display. */
export function cleanAbout(value: string | null | undefined): string | null {
  const v = value?.trim() || null
  if (!v || isWallText(v)) return null
  return v
}

function clean(value: string | null | undefined): string | null {
  const v = value?.trim() || null
  return v || null
}

function productNames(brief: SearchBrief): string[] {
  return (brief.products ?? []).map((p) => p.name.trim()).filter(Boolean)
}

/** Pick the catalog product named in the reason, preferring an exact match. */
export function productFromReason(
  reason: string,
  brief: SearchBrief
): string | null {
  const names = productNames(brief)
  if (!names.length) return null
  const lower = reason.toLowerCase()
  const hit = names
    .slice()
    .sort((a, b) => b.length - a.length)
    .find((name) => lower.includes(name.toLowerCase()))
  return hit ?? null
}

/**
 * Infer a catalog product from what the venture sells and the brief's buyer lines.
 * Used when the model left product blank but the facts are clear.
 */
export function inferProduct(
  sells: string | null,
  business: string | null,
  brief: SearchBrief
): string | null {
  const names = productNames(brief)
  if (!names.length) return null
  const text = `${sells ?? ""} ${business ?? ""}`.toLowerCase()
  if (!text.trim()) return null

  const has = (re: RegExp) => re.test(text)
  const pick = (...want: string[]) =>
    want
      .map((w) => names.find((n) => n.toLowerCase() === w.toLowerCase()))
      .find(Boolean) ?? null

  if (
    has(
      /\b(agency|agencies|consulting|b2b service|client work|growth partner|for (my )?clients)\b/
    )
  )
    return pick("Invoicing", "Payments")
  if (
    has(
      /\b(membership|community|course|cohort|info product|newsletter|paid community)\b/
    )
  )
    return pick("Storefronts", "Payments")
  if (has(/\b(marketplace|creator platform|payouts? to|pay(ing)? creators)\b/))
    return pick("Payouts", "Payments")
  if (has(/\b(high[- ]ticket|\$\d+k|\b\d+k offer)\b/))
    return pick("Financing / BNPL", "Payments")
  if (
    has(/\b(ecommerce|e-commerce|dtc|shopify|amazon fba|online store|brand)\b/)
  )
    return pick("Payments", "Storefronts")
  if (has(/\b(saas|software|app|platform)\b/))
    return pick("Payments", "Storefronts")

  for (const product of brief.products ?? []) {
    const hay = `${product.buyer} ${product.signals.join(" ")}`.toLowerCase()
    const words = hay
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 4)
      .slice(0, 8)
    if (words.some((w) => text.includes(w))) return product.name
  }
  return pick("Payments")
}

/** Company name buried in a bio or headline. */
function ventureInText(value: string | null): string | null {
  if (!value) return null
  const patterns = [
    /\b(?:founder|co-?founder|ceo|owner|partner)\b[^@|]{0,20}[@|/–-]\s*@?([A-Za-z][\w.&'’ -]{1,60})/i,
    /\b(?:building|built)\s+@([A-Za-z][\w.]{1,40})/i,
    /\bat\s+([A-Z][\w.&'’ -]{1,60})/,
    /\bCEO\s*[-–—|]\s*([A-Z][\w.&'’ -]{1,60})/,
  ]
  for (const re of patterns) {
    const m = value.match(re)
    if (m?.[1]) {
      const name = m[1]
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[.,;:!?]+$/, "")
      if (name && !/^https?:/i.test(name)) return name.slice(0, 120)
    }
  }
  return null
}

/**
 * Best guess at the current venture from the facts we hold. A company field, a
 * current experience row, a site title, or a name in the bio.
 */
export function businessFromFacts(facts: ProspectFacts): string | null {
  if (clean(facts.company)) return clean(facts.company)
  const current = facts.experience.filter(
    (e, i) => experienceStanding(e.period, i) === "Current"
  )
  if (current[0]?.company) return current[0].company.trim()
  const site = facts.sites?.[0]
  if (site?.title?.trim()) return site.title.trim()
  return (
    ventureInText(facts.headline) ??
    ventureInText(facts.title) ??
    ventureInText(facts.about)
  )
}

/**
 * Whether the facts say what the venture sells: a site we opened, a usable about,
 * or a headline that describes the offer. A bare role is not enough.
 */
export function sellsFromFacts(facts: ProspectFacts): string | null {
  const site = facts.sites?.[0]
  if (site?.text?.trim()) {
    const text = site.text.trim().replace(/\s+/g, " ")
    return text.length > 180 ? `${text.slice(0, 177)}…` : text
  }
  const about = cleanAbout(facts.about)
  if (about) {
    const first = about
      .split(/(?<=[.!?])\s+/)
      .slice(0, 2)
      .join(" ")
    return first.length > 180 ? `${first.slice(0, 177)}…` : first
  }
  const headline = clean(facts.headline)
  const title = clean(facts.title)
  if (headline && headline.length > 12) {
    if (!title || headline !== title) return headline
  }
  if (
    title &&
    title.length > 12 &&
    !/^(founder|ceo|owner|co-founder)$/i.test(title)
  )
    return title
  return null
}

/** True when the facts only show a past founder role. */
export function onlyPastFounder(facts: ProspectFacts): boolean {
  const blob = [facts.title, facts.headline, facts.about]
    .filter(Boolean)
    .join(" ")
  if (!blob) return false
  if (
    /\b(ex-|former|previously|prev\.|alum)\b/i.test(blob) &&
    OWNER_ROLE.test(blob)
  ) {
    const current = facts.experience.filter(
      (e, i) => experienceStanding(e.period, i) === "Current"
    )
    const ownsNow = current.some((e) => OWNER_ROLE.test(e.title ?? ""))
    if (ownsNow) return false
    if (
      clean(facts.company) &&
      OWNER_ROLE.test(blob) &&
      !/\bex-|former/i.test(facts.title ?? "")
    )
      return false
    if (/\b(ex-|former|previously|prev\.)\b/i.test(blob)) return true
  }
  return false
}

/** True when they look like someone else's employee, not the buyer. */
export function employeeNotOwner(facts: ProspectFacts): boolean {
  const role = [facts.title, facts.headline, facts.about]
    .filter(Boolean)
    .join(" ")
  if (!role) return false
  if (OWNER_ROLE.test(role)) return false
  if (businessFromFacts(facts)) return false
  if (!EMPLOYEE_ROLE.test(role)) return false
  if ((facts.sites?.length ?? 0) > 0) return false
  return true
}

function buildReason(
  product: string,
  business: string,
  sells: string,
  claimed: string
): string {
  if (
    claimed &&
    !HEDGE.test(claimed) &&
    claimed.toLowerCase().includes(product.toLowerCase()) &&
    !/missing clear|can't tell|does not indicate/i.test(claimed)
  )
    return claimed
  const what = sells.length > 80 ? `${sells.slice(0, 77)}…` : sells
  return `${business} sells ${what}; pitch ${product}.`.slice(0, 300)
}

/**
 * Enforce the strong-match rules. Returns a copy; the input is not mutated.
 * `claimed` are the fields the model returned (may be empty).
 */
export function gateScore(
  claimed: {
    score: number
    confidence: "high" | "low"
    reason: string
    business?: string | null
    sells?: string | null
    product?: string | null
  },
  facts: ProspectFacts,
  brief: SearchBrief
): FitFields {
  const names = productNames(brief)
  const business = clean(claimed.business) ?? businessFromFacts(facts)
  const sells = clean(claimed.sells) ?? sellsFromFacts(facts)
  let product = clean(claimed.product)
  if (product && names.length) {
    const match = names.find((n) => n.toLowerCase() === product!.toLowerCase())
    product = match ?? null
  } else if (!product) {
    product = productFromReason(claimed.reason, brief)
  }
  if (!product) product = inferProduct(sells, business, brief)

  let score = Math.min(100, Math.max(0, Math.round(claimed.score)))
  let reason = claimed.reason.trim() || MISSING
  let confidence = claimed.confidence

  const fail = (message: string) => {
    score = Math.min(score, CAP)
    // Keep a concrete model reason when it already says what is wrong.
    reason =
      /missing|does not indicate|unclear|can't tell|cannot tell|no clear/i.test(
        claimed.reason
      )
        ? message
        : claimed.reason.trim() || message
    confidence = "low"
    return {
      score,
      confidence,
      reason,
      business,
      sells,
      product: null,
    } satisfies FitFields
  }

  if (employeeNotOwner(facts) || onlyPastFounder(facts)) {
    if (score > CAP) return fail(MISSING)
    return { score, confidence, reason, business, sells, product: null }
  }

  // Facts are enough to name a buyer: lift a timid first-pass score.
  if (business && sells && product && score > 0 && score <= CAP) {
    if (
      OWNER_ROLE.test(
        [facts.title, facts.headline, facts.about, business]
          .filter(Boolean)
          .join(" ")
      ) ||
      clean(facts.company) ||
      (facts.sites?.length ?? 0) > 0
    ) {
      score = Math.max(score, 70)
      confidence = "high"
      reason = buildReason(product, business, sells, claimed.reason)
      return { score, confidence, reason, business, sells, product }
    }
  }

  if (score <= CAP) {
    return { score, confidence, reason, business, sells, product: null }
  }

  if (!business || !sells) return fail(MISSING)
  if (!product || (names.length > 0 && !names.includes(product)))
    return fail(MISSING)
  if (HEDGE.test(reason)) {
    reason = buildReason(product, business, sells, "")
  }

  return {
    score,
    confidence,
    reason: buildReason(product, business, sells, reason),
    business,
    sells,
    product,
  }
}
