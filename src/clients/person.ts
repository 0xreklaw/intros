import { and, desc, eq, inArray } from "drizzle-orm"
import { withTenant } from "../db/client"
import { mergeJson } from "../db/json"
import {
  companies,
  fitScores,
  people,
  personIdentities,
  relationshipEdges,
} from "../db/schema/index"
import { factsBrief, factsText, hasFacts } from "../intelligence/brief"
import { queryHash, sha1 } from "../intelligence/context"
import { llmConfigured, writeBrief } from "../intelligence/llm"
import { storedContacts } from "./contacts"
import { rec, text } from "./parse"
import { profileLinks, prospectFacts } from "./profiles"
import { ClientError, assertClient } from "./service"
import { getScoredOffer } from "./settings"
import {
  SOCIAL_PLATFORMS,
  type EnrichSummary,
  type ProspectProfile,
} from "./types"

/**
 * One prospect in full: every fact we hold, and a short written profile of them. The profile
 * is written by the LLM once per version of the facts and kept on the person; without an LLM,
 * or if the call fails, it is assembled from the facts directly.
 */

interface StoredBrief {
  text: string
  factsHash: string
}

/** Email, phone, socials and the latest reason, for the people an agent wants to reach. */
export async function reachFor(
  tenantId: string,
  personIds: string[]
): Promise<EnrichSummary["reached"]> {
  if (!personIds.length) return []
  const hash = queryHash(await getScoredOffer(tenantId))
  return withTenant(tenantId, async (db) => {
    const rows = await db
      .select({
        id: people.id,
        name: people.name,
        metadata: people.metadata,
      })
      .from(people)
      .where(and(eq(people.tenantId, tenantId), inArray(people.id, personIds)))
    const identities = await db
      .select({
        personId: personIdentities.personId,
        provider: personIdentities.provider,
        handle: personIdentities.handle,
        url: personIdentities.url,
      })
      .from(personIdentities)
      .where(
        and(
          eq(personIdentities.tenantId, tenantId),
          inArray(personIdentities.personId, personIds),
          inArray(personIdentities.provider, [...SOCIAL_PLATFORMS])
        )
      )
    const scores = await db
      .select({
        personId: fitScores.personId,
        queryHash: fitScores.queryHash,
        score: fitScores.score,
        reason: fitScores.reason,
        createdAt: fitScores.createdAt,
      })
      .from(fitScores)
      .where(
        and(
          eq(fitScores.tenantId, tenantId),
          inArray(fitScores.personId, personIds)
        )
      )
      .orderBy(desc(fitScores.createdAt))

    const byPerson = new Map<string, (typeof scores)[number]>()
    for (const score of scores) {
      const current = byPerson.get(score.personId)
      if (!current || (score.queryHash === hash && current.queryHash !== hash))
        byPerson.set(score.personId, score)
    }

    return rows.map((row) => {
      const contacts = storedContacts(row.metadata)
      const score = byPerson.get(row.id)
      return {
        personId: row.id,
        name: row.name,
        emails: contacts.emails,
        phones: contacts.phones,
        socials: profileLinks(
          identities.filter((identity) => identity.personId === row.id)
        ),
        reason: score?.reason ?? null,
        fit: score ? score.score / 100 : null,
      }
    })
  })
}

export async function getProspectProfile(params: {
  tenantId: string
  clientId: string
  personId: string
  /** Allow a model call to write the profile when none is saved for the current facts. */
  write: boolean
}): Promise<ProspectProfile> {
  const { tenantId, personId } = params

  const loaded = await withTenant(tenantId, async (db) => {
    await assertClient(db, tenantId, params.clientId)

    // Only people in this client's networks are shown here.
    const employees = await db
      .select({ id: people.id })
      .from(people)
      .where(
        and(
          eq(people.tenantId, tenantId),
          eq(people.companyId, params.clientId)
        )
      )
    const known = employees.length
      ? await db
          .select({ id: relationshipEdges.id })
          .from(relationshipEdges)
          .where(
            and(
              eq(relationshipEdges.tenantId, tenantId),
              eq(relationshipEdges.targetPersonId, personId),
              inArray(
                relationshipEdges.ownerPersonId,
                employees.map((e) => e.id)
              )
            )
          )
          .limit(1)
      : []
    if (!known.length) return null

    const [row] = await db
      .select({
        name: people.name,
        title: people.title,
        summary: people.summary,
        metadata: people.metadata,
        company: companies.name,
        industry: companies.industry,
      })
      .from(people)
      .leftJoin(
        companies,
        and(
          eq(companies.id, people.companyId),
          eq(companies.tenantId, people.tenantId)
        )
      )
      .where(and(eq(people.tenantId, tenantId), eq(people.id, personId)))
      .limit(1)
    if (!row) return null

    const identities = await db
      .select({
        provider: personIdentities.provider,
        handle: personIdentities.handle,
        url: personIdentities.url,
      })
      .from(personIdentities)
      .where(
        and(
          eq(personIdentities.tenantId, tenantId),
          eq(personIdentities.personId, personId),
          inArray(personIdentities.provider, [...SOCIAL_PLATFORMS])
        )
      )
    return { row, identities }
  })
  if (!loaded)
    throw new ClientError("Person not found in this client's networks", 404)

  const { row, identities } = loaded
  const facts = prospectFacts(row)
  const [reach] = await reachFor(tenantId, [personId])

  // The written profile: saved copy if the facts have not changed, else write one.
  const factsString = factsText(facts)
  const factsHash = sha1(factsString)
  const saved = row.metadata?.brief as StoredBrief | undefined
  let brief: ProspectProfile["brief"] | null =
    saved?.text && saved.factsHash === factsHash
      ? { text: saved.text, source: "ai" }
      : null

  if (!brief && params.write && llmConfigured() && hasFacts(facts)) {
    try {
      const written = await writeBrief(factsString)
      brief = { text: written, source: "ai" }
      await withTenant(tenantId, async (db) => {
        await db
          .update(people)
          .set({
            metadata: mergeJson(people.metadata, {
              brief: { text: written, factsHash } satisfies StoredBrief,
            }),
          })
          .where(and(eq(people.tenantId, tenantId), eq(people.id, personId)))
      })
    } catch (err) {
      // Fall through to the plain version; the page still works.
      console.error("Could not write a prospect brief:", (err as Error).message)
    }
  }

  return {
    personId,
    name: row.name,
    title: row.title,
    company: row.company,
    industry: row.industry,
    location: facts.location,
    headline: facts.headline,
    about: facts.about,
    experience: facts.experience.map((e) => ({
      title: e.title,
      company: e.company,
      period: e.period ?? null,
    })),
    skills: facts.skills,
    sites: (facts.sites ?? []).map((site) => ({
      url: site.url,
      title: site.title,
    })),
    enrichedAt: text(row.metadata?.enrichedAt),
    profiles: profileLinks(identities),
    emails: reach?.emails ?? [],
    phones: reach?.phones ?? [],
    reachReady: Boolean(rec(row.metadata?.contacts)?.lookedUp),
    reason: reach?.reason ?? null,
    fit: reach?.fit ?? null,
    brief: brief ?? { text: factsBrief(facts), source: "facts" },
  }
}
