import { z } from "zod"

/**
 * What a search means, written once by the model and then given to every judgement of that
 * search. Without it each batch of people is scored against its own reading of the words, and
 * scores drift between batches.
 *
 * For an offer, the brief is the buyer logic: which product fits which situation. The cheap
 * scoring model then applies that logic. It does not have to invent it once per person.
 */
export interface OfferProduct {
  name: string
  /** Who buys this, in a few words. */
  buyer: string
  /** Situations that reveal the need, even when the person never names the product. */
  signals: string[]
}

export interface SearchBrief {
  /** One sentence: who is worth an introduction. */
  summary: string
  /** What is being sold, in one sentence. Empty when this is a plain person search. */
  offer?: string
  /** Each thing being sold, and the situation that creates a buyer. */
  products?: OfferProduct[]
  /** Things that must be true of a match. */
  mustHave: string[]
  /** Things that make a match stronger. */
  plus: string[]
  /** Things that rule someone out. */
  rulesOut: string[]
  /** How to treat people whose facts do not say. */
  whenUnknown: string
}

const lines = z.array(z.string().trim().min(1).max(200)).max(8).catch([])

const productSchema = z.object({
  name: z.string().trim().min(1).max(80),
  buyer: z.string().trim().min(1).max(200),
  signals: z.array(z.string().trim().min(1).max(160)).max(4).catch([]),
})

const briefSchema = z.object({
  summary: z.string().trim().min(1).max(300),
  offer: z.string().trim().max(300).catch(""),
  products: z
    .array(z.unknown())
    .max(40)
    .catch([])
    .transform((items) =>
      items
        .flatMap((item) => {
          const parsed = productSchema.safeParse(item)
          return parsed.success ? [parsed.data] : []
        })
        .slice(0, 20)
    ),
  mustHave: lines,
  plus: lines,
  rulesOut: lines,
  whenUnknown: z.string().trim().max(300).catch(""),
})

/** Read the model's reply. Returns null when it is not a usable brief. */
export function parseBrief(content: string): SearchBrief | null {
  let json: unknown
  try {
    json = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ""))
  } catch {
    return null
  }
  const parsed = briefSchema.safeParse(json)
  return parsed.success ? parsed.data : null
}

const section = (label: string, items: string[]) =>
  items.length ? [`${label}:`, ...items.map((i) => `- ${i}`)] : []

/** Saved briefs from before offers existed have no product list. */
export function normalizeBrief(brief: SearchBrief): SearchBrief & {
  offer: string
  products: OfferProduct[]
} {
  return {
    ...brief,
    offer: brief.offer ?? "",
    products: brief.products ?? [],
  }
}

/** The brief as text for a prompt. */
export function briefText(brief: SearchBrief): string {
  const full = normalizeBrief(brief)
  const products = full.products.flatMap((product) => [
    `${product.name}: ${product.buyer}`,
    ...product.signals.map((signal) => `- ${signal}`),
  ])
  return [
    full.offer ? `Selling: ${full.offer}` : "",
    `Looking for: ${full.summary}`,
    ...(products.length ? ["Who needs what:", ...products] : []),
    ...section("Must be true", full.mustHave),
    ...section("Makes a match stronger", full.plus),
    ...section("Rules someone out", full.rulesOut),
    full.whenUnknown ? `When the facts do not say: ${full.whenUnknown}` : "",
  ]
    .filter(Boolean)
    .join("\n")
}
