import { and, eq, inArray, isNull } from "drizzle-orm"
import { withTenant } from "../db/client"
import { mergeJson } from "../db/json"
import {
  companies,
  people,
  personIdentities,
  relationshipEdges,
} from "../db/schema/index"
import { recordCall, tregCall, tregConfigured } from "../enrichment/index"
import {
  emailsFrom,
  phonesFrom,
  socialsFromProfile,
  reachReady,
  storedContacts,
} from "./contacts"
import { cleanAbout, isWallText } from "../intelligence/gate"
import { linksIn } from "./pages"
import { list, rec, text } from "./parse"
import { readPersonPage } from "./read-page"
import { reachFor } from "./person"
import { assertClient, findOrCreateCompany, linkedinSlug } from "./service"
import { profileUrl, type EnrichSummary, type SocialPlatform } from "./types"

/**
 * Context for the people worth a closer look. For each person with a LinkedIn profile we fetch
 * the full profile once, keep a short digest in `people.summary` (what the fit score reads),
 * and set their title, company and industry. The raw response is stored like any treg call.
 */

const PROFILE_TOOL = "treg.linkedin.user.profile"
const EMAIL_TOOL = "treg.people.email.find"
const PHONE_TOOL = "treg.people.phone.find"
/** What one profile costs, rounded up a little, for the estimate shown before running. */
export const ESTIMATE_PER_PROFILE_MICRO = 2000
/** A work email or a phone, capped well under the worst provider. */
const ESTIMATE_PER_CONTACT_MICRO = 20_000
const CONTACT_MAX_USD = 0.2
/** Most profiles fetched at once. */
const CONCURRENCY = 5
const DIGEST_MAX = 1200

export interface LinkedinProfile {
  headline: string | null
  title: string | null
  company: string | null
  industry: string | null
  about: string | null
  location: string | null
  experience: { title: string | null; company: string; period: string | null }[]
  skills: string[]
}

/** Company name buried in a headline such as "Founder @ Acme" or "CEO at Acme | …". */
function companyFromHeadline(headline: string | null): string | null {
  if (!headline) return null
  const at = headline.match(
    /\b(?:founder|co-?founder|ceo|owner|cto|coo)\b[^@|]{0,40}[@|/]\s*([^|·•\n]+)/i
  )
  if (at?.[1]) {
    const name = at[1].replace(/\s+/g, " ").trim()
    if (name && !/^https?:/i.test(name)) return name.slice(0, 120)
  }
  const atWord = headline.match(/\bat\s+([A-Z][\w.&'’ -]{1,60})/)
  if (atWord?.[1]) return atWord[1].replace(/\s+/g, " ").trim().slice(0, 120)
  return null
}

function experienceFrom(raw: Record<string, unknown> | null) {
  return list(raw?.experiences ?? raw?.experience).flatMap((e) => {
    const company = text(e.name) ?? text(e.company) ?? text(e.companyName)
    return company
      ? [
          {
            title: text(e.jobTitle) ?? text(e.title),
            company,
            period:
              text(e.dateRange) ?? text(e.duration) ?? text(e.period) ?? null,
          },
        ]
      : []
  })
}

/**
 * Read the fields we use from treg's LinkedIn profile response.
 * Live payloads put the person in `output` and again in `raw.rows[0]` (current_company,
 * headline, about). Older fixtures used `raw.experiences` / `raw.companyName`.
 */
export function parseLinkedinProfile(body: unknown): LinkedinProfile | null {
  const root = rec(body)
  const out = rec(root?.output)
  const raw = rec(root?.raw)
  const row = list(raw?.rows)
    .map((item) => rec(item))
    .find(Boolean) as Record<string, unknown> | undefined
  if (!out && !raw && !row) return null

  const experience = experienceFrom(raw).length
    ? experienceFrom(raw)
    : experienceFrom(row ?? null)

  const headline =
    text(out?.headline) ?? text(row?.headline) ?? text(raw?.title)
  const about = cleanAbout(
    text(out?.about) ?? text(row?.about) ?? text(raw?.description)
  )
  const company =
    text(row?.current_company) ??
    text(raw?.companyName) ??
    text(out?.company) ??
    experience[0]?.company ??
    companyFromHeadline(headline)

  const title =
    text(raw?.jobTitle) ??
    text(row?.title) ??
    experience[0]?.title ??
    (headline && !company ? headline : null)

  return {
    headline,
    title,
    company,
    industry: text(raw?.industry) ?? text(row?.industry),
    about,
    location: text(out?.location) ?? text(row?.location) ?? text(raw?.location),
    experience,
    skills: list(raw?.skills ?? row?.skills).flatMap(
      (s) => text(s.name) ?? text(s) ?? []
    ),
  }
}

/** True when a saved profile has enough to score: a company or experience, or a real about. */
export function profileIsUseful(profile: LinkedinProfile): boolean {
  if (profile.company) return true
  if (profile.experience.length) return true
  if (profile.about && !isWallText(profile.about)) return true
  return false
}

/** Whether this person has a useful LinkedIn profile on file. */
export function hasEnrichedProfile(
  metadata: Record<string, unknown> | null | undefined
): boolean {
  if (!metadata?.enrichedAt) return false
  const stored = rec(metadata.profile)
  if (!stored) return false
  return profileIsUseful({
    headline: text(stored.headline),
    title: text(stored.title),
    company: text(stored.company),
    industry: text(stored.industry),
    about: text(stored.about),
    location: text(stored.location),
    experience: list(stored.experience).flatMap((e) => {
      const company = text(e.company)
      return company
        ? [
            {
              title: text(e.title),
              company,
              period: text(e.period),
            },
          ]
        : []
    }),
    skills: [],
  })
}

/** The short text the fit score reads. Headline first, then the rest in order of usefulness. */
export function profileDigest(p: LinkedinProfile): string {
  const parts = [
    p.headline,
    p.about ? `About: ${p.about.slice(0, 500)}` : null,
    p.experience.length
      ? `Experience: ${p.experience
          .slice(0, 4)
          .map((e) => (e.title ? `${e.title} at ${e.company}` : e.company))
          .join("; ")}`
      : null,
    p.skills.length ? `Skills: ${p.skills.slice(0, 8).join(", ")}` : null,
  ].filter((x) => x !== null)
  return parts.join("\n").slice(0, DIGEST_MAX)
}

/** Links in the bio that are not already saved as an opened page. Two is enough to see the business. */
function unreadLinks(
  summary: string | null,
  metadata: Record<string, unknown> | null
): string[] {
  const opened = new Set(
    list(metadata?.pages).flatMap((p) => {
      const url = text(p.url)
      const finalUrl = text(p.finalUrl)
      return [url, finalUrl].flatMap((value) => value ?? [])
    })
  )
  return linksIn(summary ?? "")
    .filter((url) => !opened.has(url))
    .slice(0, 2)
}

interface Target {
  id: string
  name: string | null
  domain: string | null
  linkedinUrl: string | null
  enriched: boolean
  emails: string[]
  phones: string[]
  reachReady: boolean
  /** Website links in the bio that have not been opened yet. At most two. */
  links: string[]
}

/** The requested people who are actually in this client's networks. */
async function loadTargets(
  tenantId: string,
  clientId: string,
  personIds: string[]
): Promise<Target[]> {
  return withTenant(tenantId, async (db) => {
    await assertClient(db, tenantId, clientId)
    const employees = await db
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.tenantId, tenantId), eq(people.companyId, clientId)))
    if (!employees.length || !personIds.length) return []

    const edges = await db
      .select({ target: relationshipEdges.targetPersonId })
      .from(relationshipEdges)
      .where(
        and(
          eq(relationshipEdges.tenantId, tenantId),
          inArray(
            relationshipEdges.ownerPersonId,
            employees.map((e) => e.id)
          ),
          inArray(relationshipEdges.targetPersonId, personIds)
        )
      )
    const ids = [...new Set(edges.map((e) => e.target))]
    if (!ids.length) return []

    const rows = await db
      .select({
        id: people.id,
        name: people.name,
        summary: people.summary,
        metadata: people.metadata,
        domain: companies.domain,
      })
      .from(people)
      .leftJoin(
        companies,
        and(
          eq(companies.id, people.companyId),
          eq(companies.tenantId, people.tenantId)
        )
      )
      .where(and(eq(people.tenantId, tenantId), inArray(people.id, ids)))
    const linkedin = await db
      .select({
        personId: personIdentities.personId,
        url: personIdentities.url,
      })
      .from(personIdentities)
      .where(
        and(
          eq(personIdentities.tenantId, tenantId),
          eq(personIdentities.provider, "linkedin"),
          inArray(personIdentities.personId, ids)
        )
      )
    const urlBy = new Map(linkedin.map((l) => [l.personId, l.url]))
    return rows.map((r) => {
      const saved = storedContacts(r.metadata)
      return {
        id: r.id,
        name: r.name,
        domain: r.domain,
        linkedinUrl: urlBy.get(r.id) ?? null,
        enriched: hasEnrichedProfile(r.metadata),
        emails: saved.emails,
        phones: saved.phones,
        links: unreadLinks(r.summary, r.metadata),
        reachReady: reachReady(r.metadata),
      }
    })
  })
}

async function saveProfile(
  tenantId: string,
  personId: string,
  profile: LinkedinProfile
) {
  await withTenant(tenantId, async (db) => {
    const [current] = await db
      .select()
      .from(people)
      .where(and(eq(people.tenantId, tenantId), eq(people.id, personId)))
      .limit(1)
    if (!current) return

    let companyId = current.companyId
    if (profile.company) {
      companyId = await findOrCreateCompany(db, tenantId, profile.company)
      // Only fill a missing industry; never overwrite one someone entered.
      if (profile.industry)
        await db
          .update(companies)
          .set({ industry: profile.industry, updatedAt: new Date() })
          .where(
            and(
              eq(companies.tenantId, tenantId),
              eq(companies.id, companyId),
              isNull(companies.industry)
            )
          )
    }

    const useful = profileIsUseful(profile)
    await db
      .update(people)
      .set({
        title: profile.title ?? current.title,
        summary: profileDigest(profile) || current.summary,
        companyId,
        metadata: mergeJson(people.metadata, {
          // Only mark enriched when the profile has a company, experience or about.
          // A thin fetch stays open for one more try on the next review.
          ...(useful ? { enrichedAt: new Date().toISOString() } : {}),
          location: profile.location,
          // Everything parsed, kept in full so the prospect view can show it all.
          profile,
        }),
        updatedAt: new Date(),
      })
      .where(and(eq(people.tenantId, tenantId), eq(people.id, personId)))
  })
}

async function saveSocials(
  tenantId: string,
  personId: string,
  links: { platform: SocialPlatform; url: string }[]
) {
  if (!links.length) return
  await withTenant(tenantId, async (db) => {
    const existing = await db
      .select({ provider: personIdentities.provider })
      .from(personIdentities)
      .where(
        and(
          eq(personIdentities.tenantId, tenantId),
          eq(personIdentities.personId, personId)
        )
      )
    const have = new Set(existing.map((row) => row.provider))
    for (const link of links) {
      if (have.has(link.platform)) continue
      const handle =
        link.platform === "linkedin"
          ? linkedinSlug(link.url)
          : link.url.split("/").filter(Boolean).pop()?.replace(/^@/, "")
      if (!handle) continue
      await db
        .insert(personIdentities)
        .values({
          tenantId,
          personId,
          provider: link.platform,
          providerId: `${link.platform}:${handle.toLowerCase()}`,
          handle,
          url: profileUrl(link.platform, handle),
        })
        .onConflictDoNothing()
      have.add(link.platform)
    }
  })
}

async function saveContacts(
  tenantId: string,
  personId: string,
  contacts: { emails: string[]; phones: string[] }
) {
  await withTenant(tenantId, async (db) => {
    const [current] = await db
      .select({ metadata: people.metadata })
      .from(people)
      .where(and(eq(people.tenantId, tenantId), eq(people.id, personId)))
      .limit(1)
    if (!current) return
    const saved = storedContacts(current.metadata)
    await db
      .update(people)
      .set({
        metadata: mergeJson(people.metadata, {
          contacts: {
            emails: [...new Set([...saved.emails, ...contacts.emails])],
            phones: [...new Set([...saved.phones, ...contacts.phones])],
            lookedUp: true,
          },
        }),
        updatedAt: new Date(),
      })
      .where(and(eq(people.tenantId, tenantId), eq(people.id, personId)))
  })
}

/**
 * Fetch a fuller profile, a work email, a phone number and any socials on the
 * profile. With `dryRun` nothing is fetched; the result is the estimate.
 */
export async function enrichPeople(params: {
  tenantId: string
  tenantSlug: string
  clientId: string
  personIds: string[]
  dryRun?: boolean
}): Promise<EnrichSummary> {
  const personIds = [...new Set(params.personIds)]
  const targets = await loadTargets(params.tenantId, params.clientId, personIds)
  const todo = targets.filter(
    (t) =>
      t.links.length > 0 || (t.linkedinUrl && (!t.enriched || !t.reachReady))
  )
  const estimate = todo.reduce((sum, target) => {
    if (!target.linkedinUrl) return sum
    return (
      sum +
      (target.enriched ? 0 : ESTIMATE_PER_PROFILE_MICRO) +
      (target.reachReady ? 0 : ESTIMATE_PER_CONTACT_MICRO * 2)
    )
  }, 0)
  const summary: EnrichSummary = {
    people: todo.length,
    skipped: personIds.length - todo.length,
    costMicro: estimate,
    errors: [],
    reached: [],
  }
  const fillReached = async () => {
    summary.reached = await reachFor(
      params.tenantId,
      targets.map((t) => t.id)
    )
  }
  if (params.dryRun || !todo.length) {
    await fillReached()
    return summary
  }
  if (!tregConfigured() && todo.some((t) => t.linkedinUrl)) {
    summary.errors.push(
      "treg is not configured. Set TREG_API_KEY in .env and restart."
    )
    if (todo.every((t) => !t.links.length)) {
      summary.people = 0
      summary.costMicro = 0
      await fillReached()
      return summary
    }
  }

  summary.costMicro = 0
  summary.people = 0

  const lookup = async (
    target: Target,
    toolId: string,
    read: (body: unknown) => string[]
  ) => {
    const result = await tregCall({
      toolId,
      body: {
        linkedin_url: target.linkedinUrl,
        full_name: target.name,
        ...(target.domain ? { domain: target.domain } : {}),
      },
      tenantSlug: params.tenantSlug,
      feature: "person-reach",
      maxCostUsd: CONTACT_MAX_USD,
    })
    summary.costMicro += result.costMicro
    const values = result.ok ? read(result.body) : []
    await recordCall({
      tenantId: params.tenantId,
      toolId,
      personId: target.id,
      result,
      outcome: !result.ok ? "error" : values.length ? "hit" : "miss",
    })
    if (!result.ok && result.error) summary.errors.push(result.error)
    return values
  }

  const enrichOne = async (target: Target) => {
    const canCall = tregConfigured() && Boolean(target.linkedinUrl)
    if (canCall && !target.enriched && target.linkedinUrl) {
      const result = await tregCall({
        toolId: PROFILE_TOOL,
        body: { linkedin_url: target.linkedinUrl },
        tenantSlug: params.tenantSlug,
        feature: "person-profile",
        maxCostUsd: 0.1,
      })
      summary.costMicro += result.costMicro
      const profile = result.ok ? parseLinkedinProfile(result.body) : null
      await recordCall({
        tenantId: params.tenantId,
        toolId: PROFILE_TOOL,
        personId: target.id,
        result,
        outcome: profile ? "hit" : "error",
      })
      if (result.ok)
        await saveSocials(
          params.tenantId,
          target.id,
          socialsFromProfile(result.body)
        )
      if (!profile) {
        summary.errors.push(result.error ?? "No profile returned")
      } else {
        await saveProfile(params.tenantId, target.id, profile)
      }
    }
    const emails =
      !canCall || target.reachReady
        ? []
        : await lookup(target, EMAIL_TOOL, emailsFrom)
    const phones =
      !canCall || target.reachReady
        ? []
        : await lookup(target, PHONE_TOOL, phonesFrom)
    if (canCall && !target.reachReady)
      await saveContacts(params.tenantId, target.id, { emails, phones })
    let opened = 0
    for (const url of target.links) {
      const page = await readPersonPage({
        tenantId: params.tenantId,
        personId: target.id,
        url,
      })
      if ("error" in page) summary.errors.push(page.error)
      else opened++
    }
    if (canCall || opened) summary.people++
  }

  let next = 0
  const worker = async () => {
    while (next < todo.length) {
      const target = todo[next++]!
      try {
        await enrichOne(target)
      } catch (err) {
        // One person's failure (say, a database error after the fetch) must not stop the rest.
        summary.errors.push((err as Error).message)
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker)
  )
  summary.skipped = personIds.length - summary.people
  await fillReached()
  return summary
}
