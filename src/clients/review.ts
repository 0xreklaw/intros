import { factsText } from "../intelligence/brief"
import { gateScore } from "../intelligence/gate"
import {
  reviewCandidates,
  type AgentCandidate,
  type AgentHooks,
} from "../intelligence/agent"
import { openRouterChat, rejectCompetitors } from "../intelligence/llm"
import { tregConfigured } from "../enrichment/index"
import { rankScore } from "../intelligence/verdict"
import { ESTIMATE_PER_PROFILE_MICRO, enrichPeople } from "./enrich-people"
import { linksIn } from "./pages"
import { readPersonPage } from "./read-page"
import { loadPool, warmthOf, type PoolPerson } from "./pool"
import {
  ensureBrief,
  saveJudgements,
  scoreAndSave,
  type Judged,
} from "./scoring"
import { getSearchSettings } from "./settings"
import type { AgentActivity } from "./types"

/**
 * Wires the review agent to the app: which people it looks at, how it fetches profiles, and
 * how what it decides is kept.
 */

/** Most people the agent is asked to look at in one search. */
const REVIEW_SIZE = 40
/** Below this (0 to 100) a person is not close enough to be worth a second look. */
const MIN_REVIEW_SCORE = 30
/** Most unread bio links opened for one person before the agent runs. */
const LINKS_PER_PERSON = 2

/**
 * The best matches by final rank that the agent has not yet looked at. Empty means nothing
 * is left to review, so asking again is free.
 */
export function reviewTargets(
  pool: PoolPerson[],
  judged: Map<string, Judged>
): PoolPerson[] {
  return pool
    .flatMap((p) => {
      const j = judged.get(p.id)
      return j && j.score >= MIN_REVIEW_SCORE
        ? [{ p, j, rank: rankScore(j.score / 100, warmthOf(p)) }]
        : []
    })
    .sort((a, b) => b.rank - a.rank)
    .slice(0, REVIEW_SIZE)
    .filter((x) => x.j.source !== "agent")
    .map((x) => x.p)
}

const introducers = (p: PoolPerson) =>
  p.paths
    .slice(0, 3)
    .map(
      (path) =>
        `${path.employeeName ?? "An employee"} (${path.relationshipType} on ${path.platform})`
    )
    .join("; ")

/** Unread website links on a person, from their bio and about. */
function unreadLinks(p: PoolPerson): string[] {
  const opened = new Set(
    (p.facts.sites ?? []).flatMap((site) => {
      try {
        return [new URL(site.url).hostname.toLowerCase().replace(/^www\./, "")]
      } catch {
        return []
      }
    })
  )
  const text = [p.facts.about, p.facts.headline, factsText(p.facts)]
    .filter(Boolean)
    .join("\n")
  return linksIn(text)
    .filter((url) => {
      try {
        const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "")
        return !opened.has(host)
      } catch {
        return false
      }
    })
    .slice(0, LINKS_PER_PERSON)
}

async function dropCompetitors(params: {
  query: string
  brief: Awaited<ReturnType<typeof ensureBrief>>
  people: PoolPerson[]
  judged: Map<string, Judged>
}): Promise<{
  kept: PoolPerson[]
  rejected: { person: PoolPerson; judged: Judged }[]
}> {
  const rejected: { person: PoolPerson; judged: Judged }[] = []
  if (!params.people.length) return { kept: [], rejected }
  try {
    const decisions = await rejectCompetitors({
      query: params.query,
      brief: params.brief,
      cards: params.people.map((p) => factsText(p.facts)),
    })
    const kept: PoolPerson[] = []
    params.people.forEach((person, i) => {
      const no = decisions[i]
      if (!no) {
        kept.push(person)
        return
      }
      rejected.push({
        person,
        judged: {
          ...gateScore(no, person.facts, params.brief),
          source: "agent",
        },
      })
    })
    return { kept, rejected }
  } catch (err) {
    console.error("Could not check for competitors:", (err as Error).message)
    return { kept: params.people, rejected }
  }
}

export async function runReview(params: {
  tenantId: string
  tenantSlug: string
  clientId: string
  query: string
  qHash: string
  pool: PoolPerson[]
  judged: Map<string, Judged>
}): Promise<{
  /** Judgements to show, with the agent's changes. */
  judged: Map<string, Judged>
  /** People whose facts changed during the review. */
  refreshed: PoolPerson[]
  activity: AgentActivity
} | null> {
  const targets = reviewTargets(params.pool, params.judged)
  if (!targets.length) return null

  const brief = await ensureBrief(params.tenantId, params.query, params.qHash)
  const canFetch = tregConfigured()
  const budgetMicro = canFetch
    ? (await getSearchSettings(params.tenantId)).budgetMicro
    : 0

  // Open unread bio links in code before the agent runs, so "Founder @ t.co/…" becomes
  // what the site sells. Then rescore anyone whose facts changed.
  const pageIds = new Set<string>()
  for (const person of targets) {
    for (const url of unreadLinks(person)) {
      const result = await readPersonPage({
        tenantId: params.tenantId,
        personId: person.id,
        url,
      })
      if (!("error" in result)) pageIds.add(person.id)
    }
  }

  let working = targets
  if (pageIds.size) {
    const fresh = await loadPool(params.tenantId, params.clientId, [...pageIds])
    const scored = await scoreAndSave({
      tenantId: params.tenantId,
      query: params.query,
      qHash: params.qHash,
      brief,
      people: fresh,
    })
    for (const person of fresh) {
      const j = scored.get(person.id)
      if (j) params.judged.set(person.id, j)
    }
    const byId = new Map(fresh.map((p) => [p.id, p]))
    working = targets.map((p) => byId.get(p.id) ?? p)
  }

  // Drop competitors after pages are opened, so the company on the site is in the facts.
  const { kept: afterReject, rejected } = await dropCompetitors({
    query: params.query,
    brief,
    people: working,
    judged: params.judged,
  })

  const candidates: AgentCandidate[] = afterReject.map((p) => {
    const j = params.judged.get(p.id)!
    return {
      id: p.id,
      name: p.facts.name,
      facts: factsText(p.facts),
      introducers: introducers(p),
      score: j.score,
      confidence: j.confidence,
      reason: j.reason,
      canEnrich: canFetch && Boolean(p.linkedinUrl) && !p.enriched,
    }
  })

  const fetchedIds = new Set<string>()
  const agentPageIds = new Set<string>()
  const hooks: AgentHooks = {
    enrich: async (ids) => {
      const summary = await enrichPeople({
        tenantId: params.tenantId,
        tenantSlug: params.tenantSlug,
        clientId: params.clientId,
        personIds: ids,
      })
      const after = await loadPool(params.tenantId, params.clientId, ids)
      const fetched = after.filter((p) => p.enriched).map((p) => p.id)
      for (const id of fetched) fetchedIds.add(id)
      return { fetched, costMicro: summary.costMicro, errors: summary.errors }
    },
    readPage: async (id, url) => {
      const result = await readPersonPage({
        tenantId: params.tenantId,
        personId: id,
        url,
      })
      if (!("error" in result)) agentPageIds.add(id)
      return result
    },
    rescore: async (ids) => {
      const fresh = await loadPool(params.tenantId, params.clientId, ids)
      const scored = await scoreAndSave({
        tenantId: params.tenantId,
        query: params.query,
        qHash: params.qHash,
        brief,
        people: fresh,
      })
      return new Map(
        fresh.flatMap((p) => {
          const s = scored.get(p.id)
          return s ? [[p.id, { ...s, facts: factsText(p.facts) }] as const] : []
        })
      )
    },
  }

  const result = candidates.length
    ? await reviewCandidates({
        query: params.query,
        brief,
        candidates,
        hooks,
        chat: openRouterChat,
        budgetMicro,
        costPerProfileMicro: ESTIMATE_PER_PROFILE_MICRO,
      })
    : {
        judgements: new Map<
          string,
          {
            score: number
            confidence: "high" | "low"
            reason: string
            business: string | null
            sells: string | null
            product: string | null
          }
        >(),
        reviewed: 0,
        enriched: 0,
        costMicro: 0,
        notes: null,
        error: null,
      }

  const activity: AgentActivity = {
    reviewed: result.reviewed + rejected.length,
    enriched: result.enriched,
    costMicro: result.costMicro,
    notes: result.notes,
    error: result.error,
  }

  if (result.error && result.reviewed === 0 && !rejected.length)
    return { judged: params.judged, refreshed: [], activity }

  const changed = [...new Set([...fetchedIds, ...pageIds, ...agentPageIds])]
  const refreshed = changed.length
    ? await loadPool(params.tenantId, params.clientId, changed)
    : []
  const freshBy = new Map(refreshed.map((p) => [p.id, p]))
  const workingBy = new Map(working.map((p) => [p.id, p]))

  const judged = new Map(params.judged)
  for (const row of rejected) judged.set(row.person.id, row.judged)
  const rows = [
    ...rejected,
    ...afterReject.flatMap((person) => {
      const j = result.judgements.get(person.id)
      if (!j) return []
      const next = freshBy.get(person.id) ?? workingBy.get(person.id) ?? person
      const reviewed: Judged = {
        ...gateScore(j, next.facts, brief),
        source: "agent" as const,
      }
      judged.set(person.id, reviewed)
      return [{ person: next, judged: reviewed }]
    }),
  ]
  await saveJudgements(params.tenantId, params.qHash, rows)
  return { judged, refreshed, activity }
}
