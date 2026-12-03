import { factsText } from "../intelligence/brief"
import {
  reviewCandidates,
  type AgentCandidate,
  type AgentHooks,
} from "../intelligence/agent"
import { openRouterChat, rejectCompetitors } from "../intelligence/llm"
import { tregConfigured } from "../enrichment/index"
import { rankScore } from "../intelligence/verdict"
import { ESTIMATE_PER_PROFILE_MICRO, enrichPeople } from "./enrich-people"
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

  const candidates: AgentCandidate[] = targets.map((p) => {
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

  // A cheap score treats a related company as a buyer. A stronger model drops the ones
  // that already sell the same thing, and those scores are not left for the agent to raise.
  let kept = candidates
  const rejected: { person: PoolPerson; judged: Judged }[] = []
  try {
    const decisions = await rejectCompetitors({
      query: params.query,
      brief,
      cards: candidates.map((c) => c.facts),
    })
    const still: AgentCandidate[] = []
    candidates.forEach((c, i) => {
      const no = decisions[i]
      if (!no) {
        still.push(c)
        return
      }
      rejected.push({
        person: targets[i]!,
        judged: { ...no, source: "agent" },
      })
    })
    kept = still
  } catch (err) {
    console.error("Could not check for competitors:", (err as Error).message)
  }

  const fetchedIds = new Set<string>()
  const pageIds = new Set<string>()
  const hooks: AgentHooks = {
    enrich: async (ids) => {
      const summary = await enrichPeople({
        tenantId: params.tenantId,
        tenantSlug: params.tenantSlug,
        clientId: params.clientId,
        personIds: ids,
      })
      // Who was really fetched: those now marked as enriched.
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
      if (!("error" in result)) pageIds.add(id)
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

  const result = kept.length
    ? await reviewCandidates({
        query: params.query,
        brief,
        candidates: kept,
        hooks,
        chat: openRouterChat,
        budgetMicro,
        costPerProfileMicro: ESTIMATE_PER_PROFILE_MICRO,
      })
    : {
        judgements: new Map<
          string,
          { score: number; confidence: "high" | "low"; reason: string }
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

  // If the model never answered, nothing was reviewed: leave these people for a retry.
  // Competitors already removed still stay removed.
  if (result.error && result.reviewed === 0 && !rejected.length)
    return { judged: params.judged, refreshed: [], activity }

  const changed = [...new Set([...fetchedIds, ...pageIds])]
  const refreshed = changed.length
    ? await loadPool(params.tenantId, params.clientId, changed)
    : []
  const freshBy = new Map(refreshed.map((p) => [p.id, p]))

  const judged = new Map(params.judged)
  for (const row of rejected) judged.set(row.person.id, row.judged)
  const rows = [
    ...rejected,
    ...kept.flatMap((candidate) => {
      const j = result.judgements.get(candidate.id)
      if (!j) return []
      const person =
        freshBy.get(candidate.id) ?? targets.find((t) => t.id === candidate.id)!
      const reviewed: Judged = { ...j, source: "agent" as const }
      judged.set(candidate.id, reviewed)
      return [{ person, judged: reviewed }]
    }),
  ]
  await saveJudgements(params.tenantId, params.qHash, rows)
  return { judged, refreshed, activity }
}
