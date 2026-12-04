import { z } from "zod"
import { env } from "../config"
import { briefText, parseBrief, type SearchBrief } from "./search-brief"

/**
 * Client for OpenRouter's chat completions API and the three jobs the app gives it:
 *
 *   - `interpretQuery`  turn a search into a brief every judgement shares
 *   - `scoreCards`      rate how well each person matches, with a confidence and a reason
 *   - `writeBrief`      write a short profile of one person
 *
 * The review agent in agent.ts uses `openRouterChat` directly, for tool calling. Replies are
 * validated; anything the model skips or garbles comes back as null so callers can say so.
 */

/* ------------------------------------------------------------------ */
/* Transport                                                           */
/* ------------------------------------------------------------------ */

export interface ChatMessage {
  role: "system" | "user"
  content: string
}

/** Sends messages, returns the model's reply text. Injectable so tests need no network. */
export type Complete = (messages: ChatMessage[]) => Promise<string>

export interface ToolCall {
  id: string
  type: "function"
  function: { name: string; arguments: string }
}

export interface ToolSpec {
  type: "function"
  function: { name: string; description: string; parameters: object }
}

/** A message in a tool-calling conversation. */
export type AgentMessage =
  | ChatMessage
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string }

export interface Reply {
  content: string | null
  toolCalls: ToolCall[]
}

/** One model turn, with optional tools. Injectable so tests need no network. */
export type Chat = (request: {
  messages: AgentMessage[]
  tools?: ToolSpec[]
}) => Promise<Reply>

export function llmConfigured(): boolean {
  return Boolean(env.OPENROUTER_API_KEY)
}

export const llmModel = () => env.OPENROUTER_MODEL
/** The review agent can use a stronger model; it defaults to the scoring model. */
const agentModel = () => env.OPENROUTER_AGENT_MODEL || env.OPENROUTER_MODEL

/**
 * The offer is read once. That one call uses a stronger model when no agent model is set,
 * because the brief has to infer who would buy. Rating thousands of people stays on the
 * cheaper model.
 */
const briefModel = () => env.OPENROUTER_AGENT_MODEL || "openai/gpt-4o"

const TIMEOUT_MS = 60_000

async function post(body: Record<string, unknown>): Promise<Reply> {
  const url = `${env.OPENROUTER_BASE_URL.replace(/\/$/, "")}/chat/completions`
  const send = () =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        "x-title": "intros",
      },
      body: JSON.stringify({ temperature: 0, ...body }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })

  // One retry for a dropped connection, a rate limit or a server hiccup.
  let res: Response
  try {
    res = await send()
    if (res.status === 429 || res.status >= 500)
      throw new Error(`${res.status}`)
  } catch {
    await new Promise((r) => setTimeout(r, 1000))
    res = await send()
  }

  if (!res.ok)
    throw new Error(
      `LLM request failed (${res.status}): ${(await res.text()).slice(0, 200)}`
    )
  const data = (await res.json()) as {
    choices?: {
      message?: { content?: string | null; tool_calls?: ToolCall[] }
    }[]
  }
  const message = data.choices?.[0]?.message
  return {
    content: message?.content ?? null,
    toolCalls: message?.tool_calls ?? [],
  }
}

/** One turn of a tool-calling conversation, on the agent model. */
export const openRouterChat: Chat = ({ messages, tools }) =>
  post({
    model: agentModel(),
    messages,
    ...(tools?.length ? { tools, tool_choice: "auto" } : {}),
  })

/** A JSON-mode completion. Scoring uses the cheap model. The offer brief uses a stronger one. */
function completeWith(model: string): Complete {
  return async (messages) => {
    const reply = await post({
      model,
      response_format: { type: "json_object" },
      messages,
    })
    if (!reply.content) throw new Error("LLM returned no content")
    return reply.content
  }
}

const openRouterComplete: Complete = completeWith(env.OPENROUTER_MODEL)

const unfence = (content: string) =>
  content.replace(/^```(?:json)?\s*|\s*```$/g, "")

/* ------------------------------------------------------------------ */
/* Interpret: a search becomes a brief                                 */
/* ------------------------------------------------------------------ */

const INTERPRET_PROMPT = `You decide who a company should ask for introductions to, based on what that company sells.
The user message is their offer: one product, a catalog, or a short note. It may include a section "Signals to watch for:" listing events they care about, often with a priority such as 10/10. It may end with a line starting "Focus on:" that narrows the buyers. A short note that only describes people ("founders in marketing") is still valid: treat it as the buyer, with no product list.

Put the highest-priority signals first in plus, shortened to the event itself. A signal counts only when a person's own facts show it. A source named next to a signal (a website, a registry, a launch site, a community) describes where that event might appear. It is not a feed we read. Keep the event, drop the source. Do not put those events on a product's signals list as if they were already seen; product signals are situations visible on a person's own profile.

Infer the buyer from the situation, not from keywords. Attach each product only to its own buyer. A membership, community, course, or info product is Storefronts. An agency or B2B service billing clients is Invoicing. A marketplace or creator platform that pays people out is Payouts. A high-ticket offer they sell themselves is Financing / BNPL. A brand that pays creators is Content Rewards. Payments is only for a business that charges its own customers when no narrower product fits. Someone who just started a business may need Payments even if they never say "payments". Read every product for the situation that creates the need.

A person who clearly needs any one product is a match. Do not require them to need every product.
mustHave lists only what is true of every buyer worth an introduction. For a broad catalog that is often just that they have, or are starting, something they could buy for. Leave it empty if nothing is universal.
plus lists situations that make the need sharper or more urgent.
rulesOut lists people who could not buy: no venture of their own, no say in a purchase, a business the offer cannot serve, or a company that already builds or sells the same kind of product. A competitor is not a buyer. A payments, banking, card, or checkout company does not buy payments. Someone who merely works in that category is ruled out too. An employee, closer, VA, or consultant working for someone else's offer is ruled out.
products lists each distinct thing being sold. For each, name who buys it and up to four situations that reveal the need on that person's own facts. Merge products that share a buyer.
summary is one sentence naming the buyers, not the features.
offer is one sentence on what is being sold. Leave it empty when the message is only a description of people.
whenUnknown says how to treat a thin profile: a middling score when the role could go either way, a low score when they are clearly outside it.

Keep every list short. Reply with JSON only: {"summary":"...","offer":"...","products":[{"name":"...","buyer":"...","signals":["..."]}],"mustHave":["..."],"plus":["..."],"rulesOut":["..."],"whenUnknown":"..."}`

/** Write the brief for a search. Throws if the model returns nothing usable. */
export async function interpretQuery(
  query: string,
  complete: Complete = completeWith(briefModel())
): Promise<SearchBrief> {
  const content = await complete([
    { role: "system", content: INTERPRET_PROMPT },
    { role: "user", content: `Search: ${query}` },
  ])
  const brief = parseBrief(content)
  if (!brief) throw new Error("LLM returned no usable brief")
  return brief
}

/* ------------------------------------------------------------------ */
/* Read: score people against the brief                                */
/* ------------------------------------------------------------------ */

export interface CardScore {
  /** 0 to 100. */
  score: number
  /** How sure the judge is, given the facts it had. */
  confidence: "high" | "low"
  reason: string
  /** The current venture, when the model named one. */
  business: string | null
  /** What that venture sells, from a fact. */
  sells: string | null
  /** One product from the offer brief. */
  product: string | null
}

const BATCH_SIZE = 25
const CONCURRENCY = 4
const ATTEMPTS = 2

const SCORE_PROMPT = `You help a company find people worth asking for an introduction, because those people may buy what the company sells.
You get the offer, a brief that says who needs each part of it, and a numbered list of people. Rate how likely each person is to need or buy something in the offer, from 0 to 100, using only the facts given. Infer the need from their situation. 100 means a clear, current reason they would buy. 70 means a named venture with a clear offer. 40 means the facts do not settle what they sell. 0 means they clearly would not buy.
A current role, a current offer, or a line starting "What they do now" outweighs an older role. A past job is a weak sign of what they need now. When someone has more than one current venture, use the one that matches the strongest signal in the brief and name that venture.
A bio or title that names a venture they run is enough to score above 40. Examples that are strong matches: "Founder - Nu Reach Media", "CEO - Brello Health", "Partner at a 7-figure agency", "building @acme", "Owner @shop". Do not reply "missing clear indication" when the bio already names the business. Only stay at 40 or below when there is truly no venture and no offer in the facts.
A strong match needs only one product. Pick the product that fits their situation, not a default. A membership, community, course, newsletter or info product is Storefronts when that is in the brief. An agency, growth partner or B2B service billing clients is Invoicing. A marketplace or creator platform paying people out is Payouts. A high-ticket offer they sell themselves is Financing / BNPL. Ecommerce, DTC, Shopify or Amazon brands are Payments. Payments is the fallback when they charge their own customers and no narrower product fits.
If their current company already builds or sells the same kind of product, they are a competitor or already have it. Score them 15 or below and say what their company does. Use what a named company is known for. A bank, a card issuer, a checkout company, or another payments company does not need payments, cards, or payouts sold to it. An employee, closer or VA who does not run the venture is not a buyer: stay at 40 or below.
Say how sure you are: "high" when the facts settle what they do now, "low" when a missing fact could move the score (a thin bio, a link you have not read, no company, an unclear role).
For each person fill business (the current venture, or ""), sells (what that venture sells from a fact, or ""), product (one product name exactly as written in the brief, or ""), and reason (one plain sentence of at most 25 words, with no "likely", "may", or "might"). Above 40, business, sells and product must all be filled, and the reason must name the product and the venture. Below that, say what is missing in plain words.
Reply with JSON only, one entry per person: {"results":[{"id":1,"score":80,"confidence":"high","business":"...","sells":"...","product":"...","reason":"..."}]}`

export function buildMessages(
  query: string,
  brief: SearchBrief,
  cards: string[]
): ChatMessage[] {
  const people = cards.map((card, i) => `${i + 1}.\n${card}`).join("\n\n")
  const names = (brief.products ?? [])
    .map((product) => product.name)
    .filter(Boolean)
  const named = names.length
    ? `A score above 40 must use one of these product names in the reason: ${names.join(", ")}.`
    : ""
  return [
    { role: "system", content: SCORE_PROMPT },
    {
      role: "user",
      content: [
        `Search: ${query}`,
        `Brief:\n${briefText(brief)}`,
        named,
        `People:\n\n${people}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ]
}

const optionalText = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((v) => {
    const t = typeof v === "string" ? v.trim() : ""
    return t || null
  })

const entrySchema = z.object({
  id: z.coerce.number().int(),
  // A missing or null score must be rejected, not read as 0.
  score: z
    .union([z.number(), z.string().trim().min(1).pipe(z.coerce.number())])
    .transform((n) => Math.min(100, Math.max(0, n))),
  confidence: z.enum(["high", "low"]).catch("low"),
  reason: z.string().trim().min(1).max(300),
  business: optionalText.catch(null),
  sells: optionalText.catch(null),
  product: optionalText.catch(null),
})

/** Map card index (0-based) to its score. Entries that are out of range or malformed are dropped. */
export function parseScores(
  content: string,
  count: number
): Map<number, CardScore> {
  const out = new Map<number, CardScore>()
  let json: unknown
  try {
    json = JSON.parse(unfence(content))
  } catch {
    return out
  }
  const results = (json as { results?: unknown } | null)?.results
  if (!Array.isArray(results)) return out
  for (const raw of results) {
    const r = entrySchema.safeParse(raw)
    if (!r.success) continue
    const index = r.data.id - 1
    if (index >= 0 && index < count && !out.has(index))
      out.set(index, {
        score: Math.round(r.data.score),
        confidence: r.data.confidence,
        reason: r.data.reason,
        business: r.data.business,
        sells: r.data.sells,
        product: r.data.product,
      })
  }
  return out
}

async function scoreBatch(
  query: string,
  brief: SearchBrief,
  cards: string[],
  complete: Complete
): Promise<(CardScore | null)[]> {
  let scores = new Map<number, CardScore>()
  let lastError: unknown = null
  for (let attempt = 0; attempt < ATTEMPTS && scores.size === 0; attempt++) {
    try {
      scores = parseScores(
        await complete(buildMessages(query, brief, cards)),
        cards.length
      )
    } catch (err) {
      lastError = err
    }
  }
  // A batch that failed outright is an error worth showing; a partial reply just leaves nulls.
  if (scores.size === 0 && lastError) throw lastError
  return cards.map((_, i) => scores.get(i) ?? null)
}

/**
 * Score every card against the search, in batches run a few at a time. The result lines up
 * with `cards`; people in a batch that failed after retrying come back as null. Throws only
 * when every batch failed.
 */
export async function scoreCards(params: {
  query: string
  brief: SearchBrief
  cards: string[]
  complete?: Complete
  batchSize?: number
  concurrency?: number
}): Promise<(CardScore | null)[]> {
  const complete = params.complete ?? openRouterComplete
  const size = params.batchSize ?? BATCH_SIZE
  const batches: string[][] = []
  for (let i = 0; i < params.cards.length; i += size)
    batches.push(params.cards.slice(i, i + size))

  // One failed batch must not throw away the batches that worked (they were paid for).
  // Failed batches come back as nulls; only a total failure is an error.
  const results: (CardScore | null)[][] = new Array(batches.length)
  const errors: unknown[] = []
  let next = 0
  const worker = async () => {
    while (next < batches.length) {
      const i = next++
      const batch = batches[i]!
      try {
        results[i] = await scoreBatch(
          params.query,
          params.brief,
          batch,
          complete
        )
      } catch (err) {
        errors.push(err)
        results[i] = batch.map(() => null)
      }
    }
  }
  await Promise.all(
    Array.from(
      { length: Math.min(params.concurrency ?? CONCURRENCY, batches.length) },
      worker
    )
  )
  if (errors.length === batches.length && errors[0]) throw errors[0]
  return results.flat()
}

/* ------------------------------------------------------------------ */
/* Identify: which account, if any, belongs to a person                */
/* ------------------------------------------------------------------ */

export interface AccountCandidate {
  /** The handle or profile URL. What `pickAccount` returns. */
  key: string
  name: string | null
  /** Bio, headline or role, whichever the network shows. */
  about: string | null
}

const PICK_PROMPT = `You match a person to their account on a social network.
You get who the person is (name, company, and sometimes role) and a numbered list of accounts a search returned. Choose the account only if it is clearly the same person: the name matches and nothing contradicts the company or role, or the bio mentions them or their company. A similar name alone is not enough. Common names, fan accounts, parody accounts, company accounts and accounts of other people with the same name are not matches.
Evidence that an account is the person: the bio or role names their company, a link goes to their company's website, the account is verified or has a large following that fits their role, or another account's bio points to it. A backup, secondary or fan account that says it belongs to someone else is not the person; the account it points to is. An account that only shares a name, or is their company's own account, is weaker.
When unsure, choose none. A wrong match is worse than no match.
Reply with JSON only: {"reason":"one short sentence","choice":2} for the account you choose, or {"reason":"...","choice":null}.`

/**
 * Pick the account that belongs to this person from a search's results, or null. A wrong
 * match would read a stranger's network, so the model is told to prefer none, and only a
 * choice that is really in the list is accepted.
 */
export async function pickAccount(
  person: { name: string; company: string | null; title: string | null },
  platform: string,
  candidates: AccountCandidate[],
  complete: Complete = openRouterComplete
): Promise<string | null> {
  if (!candidates.length) return null
  const who = [
    `Name: ${person.name}`,
    person.company ? `Company: ${person.company}` : null,
    person.title ? `Role: ${person.title}` : null,
  ]
    .filter(Boolean)
    .join("\n")
  const accounts = candidates
    .map(
      (c, i) =>
        `${i + 1}. ${c.key}${c.name ? ` | ${c.name}` : ""}${c.about ? ` | ${c.about.slice(0, 200)}` : ""}`
    )
    .join("\n")
  const content = await complete([
    { role: "system", content: PICK_PROMPT },
    {
      role: "user",
      content: `Network: ${platform}\n\nPerson:\n${who}\n\nAccounts:\n${accounts}`,
    },
  ])
  let choice: unknown
  try {
    choice = (JSON.parse(unfence(content)) as { choice?: unknown } | null)
      ?.choice
  } catch {
    return null
  }
  const n = typeof choice === "string" ? Number(choice) : choice
  return typeof n === "number" && Number.isInteger(n) && n >= 1
    ? (candidates[n - 1]?.key ?? null)
    : null
}

/* ------------------------------------------------------------------ */
/* Countries: which country a free-text location is in                 */
/* ------------------------------------------------------------------ */

const COUNTRY_PROMPT = `You tell which country each place is in.
You get a numbered list of locations written by people on LinkedIn or X, such as "Lahore, Punjab, Pakistan", "Greater Delhi Area", "Lae", "Austin, Texas" or "Remote". Give the ISO 3166-1 alpha-2 code of the country each is in. Use what you know about places: a city or region alone is enough when it is clearly in one country. If a place could be in several countries, is not a place ("Remote", "Earth", "Worldwide") or you are not sure, give null.
Reply with JSON only: {"countries":{"1":"PK","2":"IN","3":null}} with one entry for every number.`

const COUNTRY_BATCH = 100

/**
 * The country code of each location, or null where it cannot be told. Locations are sent in
 * batches; a batch that fails leaves its locations as null for the caller to retry later, and
 * only a total failure throws.
 */
export async function countriesOf(
  locations: string[],
  complete: Complete = openRouterComplete
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  const batches: string[][] = []
  for (let i = 0; i < locations.length; i += COUNTRY_BATCH)
    batches.push(locations.slice(i, i + COUNTRY_BATCH))
  let failed = 0
  let firstError: unknown = null
  for (const batch of batches) {
    try {
      const content = await complete([
        { role: "system", content: COUNTRY_PROMPT },
        {
          role: "user",
          content: batch.map((l, i) => `${i + 1}. ${l}`).join("\n"),
        },
      ])
      const parsed = (
        JSON.parse(unfence(content)) as {
          countries?: Record<string, unknown>
        } | null
      )?.countries
      if (!parsed || typeof parsed !== "object")
        throw new Error("Country reply was not usable")
      batch.forEach((location, i) => {
        const code = parsed[String(i + 1)]
        out.set(
          location,
          typeof code === "string" && /^[A-Za-z]{2}$/.test(code)
            ? code.toUpperCase()
            : null
        )
      })
    } catch (err) {
      failed++
      firstError ??= err
    }
  }
  if (failed === batches.length && firstError) throw firstError
  return out
}

/* ------------------------------------------------------------------ */
/* Profile: a short written briefing on one person                     */
/* ------------------------------------------------------------------ */

const PROFILE_PROMPT = `You write a short briefing about one person for someone deciding whether to ask for an introduction to them.
Use only the facts given. Write 3 to 5 plain sentences of prose. Lead with what they do now. A line that starts "What they do now, from their website" is what their site says and outweighs an older role or a short bio. If a website was read, say what it offers. Do not praise, do not guess the business from a job title, and do not repeat the facts as a list. If the facts are thin, say what is missing, including a link that was not opened.
Reply with JSON only: {"brief":"..."}`

const REJECT_PROMPT = `You remove bad introduction suggestions. The brief is what the user sells. A person is a bad suggestion when their current company already builds or sells that kind of product, or clearly competes with it. Use what you know about a named company. A handle such as @slashapp names the company. A payments, banking, card-issuing, or checkout company is not a buyer of payments or cards.
You get people who were scored as possible buyers. For each one who is a competitor or already has the product, return a score from 0 to 15 and a reason that names the company and what it sells. Omit anyone who still looks like a real buyer.
Reply with JSON only: {"results":[{"id":1,"score":10,"confidence":"high","reason":"..."}]}`

/**
 * Drop people whose company already sells what the user sells. One call, on the people
 * about to be shown. Anyone left out of the reply stays a possible buyer.
 */
export async function rejectCompetitors(params: {
  query: string
  brief: SearchBrief
  cards: string[]
  complete?: Complete
}): Promise<(CardScore | null)[]> {
  if (!params.cards.length) return []
  const complete = params.complete ?? completeWith(briefModel())
  const scored = parseScores(
    await complete([
      { role: "system", content: REJECT_PROMPT },
      {
        role: "user",
        content: `Search: ${params.query}\n\nBrief:\n${briefText(params.brief)}\n\nPeople:\n\n${params.cards
          .map((card, i) => `${i + 1}.\n${card}`)
          .join("\n\n")}`,
      },
    ]),
    params.cards.length
  )
  return params.cards.map((_, i) => {
    const row = scored.get(i)
    return row && row.score <= 15 ? row : null
  })
}

/** A written profile of one person from their facts. Throws if the model returns nothing usable. */
export async function writeBrief(
  facts: string,
  complete: Complete = openRouterComplete
): Promise<string> {
  const content = await complete([
    { role: "system", content: PROFILE_PROMPT },
    { role: "user", content: facts },
  ])
  const stripped = unfence(content)
  let text: unknown = null
  try {
    text = (JSON.parse(stripped) as { brief?: unknown } | null)?.brief
  } catch {
    // Not JSON: a plain reply is still a usable brief.
    text = stripped
  }
  const brief = typeof text === "string" ? text.trim() : ""
  if (!brief) throw new Error("LLM returned no brief")
  return brief.slice(0, 1500)
}
