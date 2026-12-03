import { eq } from "drizzle-orm"
import { withTenant } from "../db/client"
import { queryHash } from "../intelligence/context"
import { queueDefaultScores } from "../jobs/rescore"
import { isCountryCode, type CountrySettings } from "./countries"
import { tenantProfiles } from "../db/schema/index"
import { scoredQuery } from "../intelligence/offer"
import {
  SOCIAL_PLATFORMS,
  type SearchSettings,
  type SocialPlatform,
  type SocialSettings,
} from "./types"

/** Tenant settings, one row in `tenant_profiles`: the offer, the review budget and the social import options. */

const DEFAULT_QUERY = "Founders, CEOs and business owners"
/** Matches the column default: ten cents of profile fetching per search. */
const DEFAULT_BUDGET_MICRO = 100_000

const DEFAULT_SOCIAL: SocialSettings = {
  platforms: [...SOCIAL_PLATFORMS],
  maxPerList: 200,
  mutualOnly: true,
}

async function readRow(tenantId: string) {
  return withTenant(tenantId, async (db) => {
    const [row] = await db
      .select()
      .from(tenantProfiles)
      .where(eq(tenantProfiles.tenantId, tenantId))
      .limit(1)
    return row ?? null
  })
}

async function save(
  tenantId: string,
  values: Partial<typeof tenantProfiles.$inferInsert>
) {
  await withTenant(tenantId, async (db) => {
    await db
      .insert(tenantProfiles)
      .values({ tenantId, ...values })
      .onConflictDoUpdate({
        target: tenantProfiles.tenantId,
        set: { ...values, updatedAt: new Date() },
      })
  })
}

/** What this workspace sells. The ranking finds people who would buy it. */
export async function getDefaultQuery(tenantId: string): Promise<string> {
  return (await readRow(tenantId))?.defaultQuery ?? DEFAULT_QUERY
}

/** The offer plus the signals, which is what a default rating is scored against. */
export async function getScoredOffer(tenantId: string): Promise<string> {
  const row = await readRow(tenantId)
  return scoredQuery(
    row?.defaultQuery ?? DEFAULT_QUERY,
    row?.searchSignals ?? "",
    null
  )
}

export async function getSearchSettings(
  tenantId: string
): Promise<SearchSettings> {
  const row = await readRow(tenantId)
  return {
    query: row?.defaultQuery ?? DEFAULT_QUERY,
    signals: row?.searchSignals ?? "",
    budgetMicro: row?.searchBudgetMicro ?? DEFAULT_BUDGET_MICRO,
  }
}

export async function saveSearchSettings(
  tenantId: string,
  input: SearchSettings
): Promise<SearchSettings> {
  const previous = await getScoredOffer(tenantId)
  const offer = input.query.trim()
  const signals = input.signals.trim()
  await save(tenantId, {
    defaultQuery: offer,
    searchSignals: signals,
    searchBudgetMicro: input.budgetMicro,
  })
  // A new offer or a new signal list is a new search. Clients are rated again.
  const next = scoredQuery(offer, signals, null)
  if (queryHash(previous) !== queryHash(next))
    await queueDefaultScores(tenantId)
  return { query: offer, signals, budgetMicro: input.budgetMicro }
}

export async function getSocialSettings(
  tenantId: string
): Promise<SocialSettings> {
  const row = await readRow(tenantId)
  if (!row) return DEFAULT_SOCIAL
  return {
    platforms: row.socialPlatforms.filter((p): p is SocialPlatform =>
      (SOCIAL_PLATFORMS as readonly string[]).includes(p)
    ),
    maxPerList: row.socialMaxPerList,
    mutualOnly: row.socialMutualOnly,
  }
}

export async function saveSocialSettings(
  tenantId: string,
  input: SocialSettings
): Promise<SocialSettings> {
  await save(tenantId, {
    socialPlatforms: input.platforms,
    socialMaxPerList: input.maxPerList,
    socialMutualOnly: input.mutualOnly,
  })
  return input
}

/** Countries to leave out, and, when set, the only countries to keep. */
export async function getCountrySettings(
  tenantId: string
): Promise<CountrySettings> {
  const row = await readRow(tenantId)
  return {
    blocked: row?.blockedCountries.filter(isCountryCode) ?? [],
    allowed: row?.allowedCountries.filter(isCountryCode) ?? [],
  }
}

export async function saveCountrySettings(
  tenantId: string,
  input: CountrySettings
): Promise<CountrySettings> {
  const clean = (codes: string[]) => [...new Set(codes.filter(isCountryCode))]
  const blocked = clean(input.blocked)
  // A country on both lists would be blocked anyway, so it is dropped from the allow list.
  const allowed = clean(input.allowed).filter((c) => !blocked.includes(c))
  await save(tenantId, { blockedCountries: blocked, allowedCountries: allowed })
  return { blocked, allowed }
}
