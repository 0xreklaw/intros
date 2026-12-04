import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm"
import { withTenant } from "../db/client"
import { people, personIdentities, relationshipEdges } from "../db/schema/index"
import {
  recordCall,
  tregCall,
  tregConfigured,
  type TregCallResult,
} from "../enrichment/index"
import {
  ClientError,
  assertClient,
  linkedinSlug,
  normalizeHandle,
  upsertPerson,
} from "./service"
import { list, rec, text } from "./parse"
import { xProfileBio } from "./x-bio"
import { findAccounts } from "./find-accounts"
import { fetchInstagramProfile, profileSummary } from "./instagram-profile"
import { getSocialSettings } from "./settings"
import {
  PLATFORM_LABEL,
  SOCIAL_PLATFORMS,
  profileUrl,
  type EmployeeSocials,
  type SocialImportResult,
  type SocialPlatform,
} from "./types"

/**
 * Social import. For each employee we read who they follow and who follows them.
 *
 * - X gives both lists, and the overlap is a mutual. Instagram's cheap follower call is only
 *   a sample, so Instagram uses the paginated lists: who they follow first, then follower
 *   pages until those accounts show up. With mutualOnly off we also keep one-way follows.
 * - LinkedIn's public search only lists people who follow a profile, never who that profile
 *   follows, so a mutual cannot be checked. With mutualOnly on, LinkedIn is skipped.
 *
 * Each network is filled up to the account cap on its own. One network failing does not
 * cancel the others, and a network never keeps more than that cap.
 */

const MUTUAL_STRENGTH = 0.8
const ONE_WAY_STRENGTH = 0.4
const LINKEDIN_STRENGTH = 0.35
/** Hard stop for the cost of one network, in micro-USD. The next network starts fresh. */
const PLATFORM_BUDGET_MICRO = 1_000_000
const MAX_PAGES = 30
const CALL_ATTEMPTS = 3
const BIO_MAX = 160
const LOCATION_MAX = 120

/* ------------------------------------------------------------------ */
/* Employee accounts                                                   */
/* ------------------------------------------------------------------ */

/** "https://x.com/jane", "@Jane" and "jane" all become "jane". */
function handleFrom(value: string): string {
  const v = value.trim()
  if (!v.includes("/")) return normalizeHandle(v)
  const last = v.split(/[?#]/)[0]!.split("/").filter(Boolean).pop()
  return normalizeHandle(last ?? "")
}

async function readSocials(
  tenantId: string,
  employeeId: string
): Promise<EmployeeSocials> {
  const rows = await withTenant(tenantId, async (db) =>
    db
      .select({
        provider: personIdentities.provider,
        handle: personIdentities.handle,
        url: personIdentities.url,
      })
      .from(personIdentities)
      .where(
        and(
          eq(personIdentities.tenantId, tenantId),
          eq(personIdentities.personId, employeeId),
          inArray(personIdentities.provider, [...SOCIAL_PLATFORMS])
        )
      )
  )
  const socials: EmployeeSocials = { x: null, instagram: null, linkedin: null }
  for (const r of rows) {
    if (r.provider === "x") socials.x = r.handle
    else if (r.provider === "instagram") socials.instagram = r.handle
    else if (r.provider === "linkedin") socials.linkedin = r.handle
  }
  return socials
}

/**
 * Set an employee's accounts. A key left out is untouched; a blank value removes that account.
 * Every network takes a handle or a profile URL, and keeps the handle.
 */
export async function setEmployeeSocials(
  tenantId: string,
  clientId: string,
  employeeId: string,
  input: Partial<Record<SocialPlatform, string | null>>
): Promise<EmployeeSocials> {
  await withTenant(tenantId, async (db) => {
    await assertClient(db, tenantId, clientId)
    const [employee] = await db
      .select({ id: people.id })
      .from(people)
      .where(
        and(
          eq(people.tenantId, tenantId),
          eq(people.id, employeeId),
          eq(people.companyId, clientId)
        )
      )
      .limit(1)
    if (!employee) throw new ClientError("Employee not found", 404)

    for (const platform of SOCIAL_PLATFORMS) {
      const raw = input[platform]
      if (raw === undefined) continue

      const value = raw?.trim() ?? ""
      const handle = !value
        ? ""
        : platform === "linkedin"
          ? (linkedinSlug(value) ?? "")
          : handleFrom(value)
      if (value && !handle)
        throw new ClientError(
          `Could not read the ${PLATFORM_LABEL[platform]} account`,
          400
        )

      const providerId = `${platform}:${handle}`
      await db
        .delete(personIdentities)
        .where(
          and(
            eq(personIdentities.tenantId, tenantId),
            eq(personIdentities.personId, employeeId),
            eq(personIdentities.provider, platform),
            ne(personIdentities.providerId, providerId)
          )
        )
      if (!handle) continue

      const url = profileUrl(platform, handle)
      await db
        .insert(personIdentities)
        .values({
          tenantId,
          personId: employeeId,
          provider: platform,
          providerId,
          handle,
          url,
        })
        .onConflictDoUpdate({
          target: [
            personIdentities.tenantId,
            personIdentities.provider,
            personIdentities.providerId,
          ],
          set: { personId: employeeId, handle, url },
        })
    }
  })
  return readSocials(tenantId, employeeId)
}

/* ------------------------------------------------------------------ */
/* Reading lists through treg                                          */
/* ------------------------------------------------------------------ */

interface Account {
  /** The network's own id, used to match followers against following. */
  id: string
  handle: string
  name: string
  /** LinkedIn position. */
  title: string | null
  /** X bio. */
  bio: string | null
  /** Where they say they are, when the network gives it: LinkedIn and X do. */
  location: string | null
  url: string | null
}

interface Page {
  accounts: Account[]
  next: string | null
  /** The answer looks cut short and asking again may give the whole page. */
  retry?: boolean
  /** Full list size, when the network reports one. */
  total?: number | null
}

type Link = {
  account: Account
  type: "mutual" | "follower" | "following"
  strength: number
}

const idOf = (v: unknown): string | null =>
  typeof v === "string" || typeof v === "number" ? String(v) : null

/** X: body.data.followers | following, 70 per page, cursor in data.next_cursor. */
function parseX(body: unknown): Page {
  const data = rec(rec(body)?.data)
  const rows = list(data?.followers ?? data?.following ?? data?.followings)
  const accounts = rows.flatMap((u) => {
    const handle = text(u.screen_name)
    if (!handle) return []
    return [
      {
        id: idOf(u.user_id) ?? handle.toLowerCase(),
        handle: handle.toLowerCase(),
        name: text(u.name) ?? handle,
        title: null,
        bio: xProfileBio(u),
        location: text(u.location)?.slice(0, LOCATION_MAX) ?? null,
        url: `https://x.com/${handle}`,
      },
    ]
  })
  return {
    accounts,
    next: data?.more_users === true ? text(data.next_cursor) : null,
  }
}

/**
 * Instagram followers and following.
 * v2: body.data.data.items, next page in body.data.pagination_token. Often one page.
 * v3: body.data.users (or body.data.data.users), next page in next_max_id. No bios.
 */
export function parseInstagram(body: unknown): Page {
  const data = rec(rec(body)?.data)
  const nested = rec(data?.data)
  const rows = list(
    nested?.users ?? nested?.items ?? data?.users ?? data?.items
  )
  const accounts = rows.flatMap((u) => {
    const handle = text(u.username)
    if (!handle) return []
    return [
      {
        id: idOf(u.pk) ?? idOf(u.id) ?? handle.toLowerCase(),
        handle: handle.toLowerCase(),
        name: text(u.full_name) ?? handle,
        title: null,
        bio: null,
        location: null,
        url: `https://instagram.com/${handle}`,
      },
    ]
  })
  const total = Number(nested?.total ?? data?.total)
  return {
    accounts,
    next:
      text(nested?.next_max_id) ??
      text(data?.next_max_id) ??
      text(data?.pagination_token) ??
      text(nested?.pagination_token),
    total: Number.isFinite(total) ? total : null,
  }
}

/** LinkedIn (HarvestAPI): body.elements, 10 per page, page number as the cursor. */
function parseLinkedin(body: unknown): Page {
  const b = rec(body)
  const accounts = list(b?.elements).flatMap((u) => {
    const url = text(u.linkedinUrl)
    const handle = url
      ? linkedinSlug(url)
      : (text(u.publicIdentifier)?.toLowerCase() ?? null)
    if (!handle) return []
    return [
      {
        id: idOf(u.id) ?? handle,
        handle,
        name: text(u.name) ?? handle,
        title: text(u.position)?.slice(0, BIO_MAX) ?? null,
        bio: null,
        // `{ linkedinText: "Lahore, Punjab, Pakistan" }`, sometimes just a city.
        location:
          text(rec(u.location)?.linkedinText)?.slice(0, LOCATION_MAX) ?? null,
        url,
      },
    ]
  })
  const paging = rec(b?.pagination)
  const page = Number(paging?.pageNumber)
  const pages = Number(paging?.totalPages)
  // Now and then the service answers with a few people and no more pages although it reports
  // thousands of results. It lists at most 1000 (100 pages), so less than that is a short answer.
  const reachable = Math.min(Number(paging?.totalResultCount), 1000)
  return {
    accounts,
    next: page < pages ? String(page + 1) : null,
    retry: page >= pages && Number(paging?.totalElements) < reachable,
  }
}

interface Run {
  tenantId: string
  tenantSlug: string
  employeeId: string
  maxPerList: number
  costMicro: number
  /** Spend counted before the network now being read. Each network has its own ceiling. */
  budgetStart: number
}

type ListResult = { accounts: Account[]; error: string | null }

const overPlatformBudget = (run: Run) =>
  run.costMicro - run.budgetStart >= PLATFORM_BUDGET_MICRO

const BUDGET_NOTE = "Stopped at the $1.00 limit for this network."

/**
 * Instagram's follower call returns one page, often about 45 people, and no
 * further token, while reporting a total in the thousands. That page is a
 * sample, so mutuals cannot be computed from it. The following list does paginate.
 */
export function followerSample(input: {
  have: number
  page: number
  next: string | null
  total: number | null
}): boolean {
  if (input.next) return false
  if (input.total == null) return false
  return input.have + input.page < input.total
}

/**
 * Whether another page is worth reading. The cap is how many accounts this one
 * network will keep, not a total shared with the other networks.
 */
export function shouldReadMore(input: {
  kept: number
  limit: number
  open: boolean
  pages: number
  maxPages: number
}): boolean {
  if (input.kept >= input.limit) return false
  if (!input.open) return false
  return input.pages < input.maxPages
}

/** The accounts this network keeps, capped, from the follower and following lists read so far. */
export function selectAccounts<T extends { id: string }>(
  followers: T[],
  following: T[],
  mutualOnly: boolean,
  limit: number
): { account: T; type: "mutual" | "follower" | "following" }[] {
  const followingIds = new Set(following.map((account) => account.id))
  const followerIds = new Set(followers.map((account) => account.id))
  const links: { account: T; type: "mutual" | "follower" | "following" }[] = []
  for (const account of followers) {
    if (links.length >= limit) break
    if (followingIds.has(account.id)) links.push({ account, type: "mutual" })
    else if (!mutualOnly) links.push({ account, type: "follower" })
  }
  if (!mutualOnly) {
    for (const account of following) {
      if (links.length >= limit) break
      if (!followerIds.has(account.id))
        links.push({ account, type: "following" })
    }
  }
  return links
}

type ListSource = {
  toolId: string
  call: (cursor: string | null) => Promise<TregCallResult<unknown>>
  parse: (body: unknown) => Page
}

/**
 * One page. A short LinkedIn answer is asked for again, and the last good page is kept.
 * A dropped call is already retried inside the treg client. Asking again for an
 * Instagram page that has no next token returns the same sample, so that is not repeated.
 */
async function fetchPage(
  run: Run,
  source: ListSource,
  cursor: string | null
): Promise<{ page: Page | null; error: string | null }> {
  let lastError = "treg call failed"
  let lastPage: Page | null = null
  for (let attempt = 0; attempt < CALL_ATTEMPTS; attempt++) {
    if (attempt > 0 && overPlatformBudget(run)) break
    const result = await source.call(cursor)
    run.costMicro += result.costMicro
    await recordCall({
      tenantId: run.tenantId,
      toolId: source.toolId,
      personId: run.employeeId,
      result,
      outcome: result.ok ? "hit" : "error",
    })
    if (!result.ok) {
      lastError = result.error ?? lastError
      break
    }
    const page = source.parse(result.body)
    lastPage = page
    if (!page.retry) return { page, error: null }
  }
  if (lastPage) return { page: lastPage, error: null }
  return { page: null, error: lastError }
}

/**
 * Read one list until it holds `limit` accounts. A page that fails after some
 * accounts were already read keeps those accounts instead of dropping the network.
 */
async function readList(
  run: Run,
  source: ListSource,
  limit: number
): Promise<ListResult> {
  const accounts: Account[] = []
  let cursor: string | null = null
  let failure: string | null = null
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    if (
      !shouldReadMore({
        kept: accounts.length,
        limit,
        open: true,
        pages,
        maxPages: MAX_PAGES,
      })
    )
      break
    if (overPlatformBudget(run)) {
      failure = failure ?? BUDGET_NOTE
      break
    }
    const got = await fetchPage(run, source, cursor)
    if (!got.page) {
      failure = got.error
      break
    }
    accounts.push(...got.page.accounts)
    if (!got.page.next) break
    cursor = got.page.next
  }
  const kept = accounts.slice(0, limit)
  if (!kept.length && failure) return { accounts: [], error: failure }
  return { accounts: kept, error: null }
}

function listSource(
  run: Run,
  toolId: string,
  query: (cursor: string | null) => Record<string, string | undefined>,
  parse: (body: unknown) => Page
): ListSource {
  return {
    toolId,
    parse,
    call: (cursor) =>
      tregCall({
        toolId,
        query: query(cursor),
        tenantSlug: run.tenantSlug,
        feature: "social-import",
        maxCostUsd: 0.05,
      }),
  }
}

/** Instagram v3 returns up to 100 accounts a page and a real next cursor. */
const INSTAGRAM_PAGE = 100

function directionSource(
  run: Run,
  handle: string,
  which: "followers" | "following"
): ListSource {
  return listSource(
    run,
    `tikhub.x.twitter-web-fetch-user-${which === "followers" ? "followers" : "followings"}`,
    (cursor) => ({ screen_name: handle, cursor: cursor ?? undefined }),
    parseX
  )
}

function instagramSource(
  run: Run,
  handle: string,
  which: "followers" | "following"
): ListSource {
  return listSource(
    run,
    `tikhub.x.instagram-v3-get-user-${which}`,
    (cursor) => ({
      username: handle,
      count: String(INSTAGRAM_PAGE),
      max_id: cursor ?? undefined,
    }),
    parseInstagram
  )
}

const strengthOf = (type: "mutual" | "follower" | "following") =>
  type === "mutual" ? MUTUAL_STRENGTH : ONE_WAY_STRENGTH

/**
 * Instagram: read who they follow, then page through followers until those
 * accounts appear. Checking each account on its own has no API and would reread
 * a whole list per person. A one-page follower sample is not treated as mutuals.
 */
async function readInstagram(
  run: Run,
  handle: string,
  mutualOnly: boolean
): Promise<{ links: Link[]; error: string | null; sampled: boolean }> {
  const following = await readList(
    run,
    instagramSource(run, handle, "following"),
    run.maxPerList
  )
  if (!following.accounts.length && following.error)
    return { links: [], error: following.error, sampled: false }

  const followers: Account[] = []
  const wanted = new Set(following.accounts.map((account) => account.id))
  let cursor: string | null = null
  let failure: string | null = following.error
  let sampled = false

  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const seen = new Set(followers.map((account) => account.id))
    const mutuals = selectAccounts(
      followers,
      following.accounts,
      true,
      run.maxPerList
    )
    const covered = wanted.size > 0 && [...wanted].every((id) => seen.has(id))
    if (mutualOnly && (mutuals.length >= run.maxPerList || covered)) break
    if (!mutualOnly && followers.length >= run.maxPerList) break
    if (overPlatformBudget(run)) {
      failure = failure ?? BUDGET_NOTE
      break
    }
    const got = await fetchPage(
      run,
      instagramSource(run, handle, "followers"),
      cursor
    )
    if (!got.page) {
      failure = got.error
      break
    }
    if (
      followerSample({
        have: followers.length,
        page: got.page.accounts.length,
        next: got.page.next,
        total: got.page.total ?? null,
      })
    )
      sampled = true
    followers.push(...got.page.accounts)
    if (!got.page.next) break
    cursor = got.page.next
  }

  if (mutualOnly && sampled) return { links: [], error: null, sampled: true }
  const picked = selectAccounts(
    followers,
    following.accounts,
    mutualOnly,
    run.maxPerList
  )
  const links = picked.map((link) => ({
    ...link,
    strength: strengthOf(link.type),
  }))
  if (!links.length && failure)
    return { links: [], error: failure, sampled: false }
  return { links, error: null, sampled }
}

/**
 * Followers and following from X. Pages keep coming until this network has its
 * own cap of accounts, or a list ends. One side failing keeps whatever the
 * other side already provided.
 */
async function readTwoWay(
  run: Run,
  platform: "x" | "instagram",
  handle: string,
  mutualOnly: boolean
): Promise<{ links: Link[]; error: string | null; sampled: boolean }> {
  const followers: Account[] = []
  const following: Account[] = []
  let followerCursor: string | null = null
  let followingCursor: string | null = null
  let followerOpen = true
  let followingOpen = true
  let failure: string | null = null
  if (platform === "instagram") return readInstagram(run, handle, mutualOnly)

  let followersAreSample = false
  const mutualsOnly = () => mutualOnly && !followersAreSample

  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const kept = selectAccounts(
      followers,
      following,
      mutualsOnly(),
      run.maxPerList
    )
    if (
      !shouldReadMore({
        kept: kept.length,
        limit: run.maxPerList,
        open: followerOpen || followingOpen,
        pages,
        maxPages: MAX_PAGES,
      })
    )
      break
    if (
      mutualsOnly() &&
      ((!followerOpen && !followers.length) ||
        (!followingOpen && !following.length))
    )
      break
    if (overPlatformBudget(run)) {
      failure = failure ?? BUDGET_NOTE
      break
    }

    if (followerOpen) {
      const got = await fetchPage(
        run,
        directionSource(run, handle, "followers"),
        followerCursor
      )
      if (!got.page) {
        failure = got.error
        followerOpen = false
      } else {
        if (
          followerSample({
            have: followers.length,
            page: got.page.accounts.length,
            next: got.page.next,
            total: got.page.total ?? null,
          })
        )
          followersAreSample = true
        followers.push(...got.page.accounts)
        followerCursor = got.page.next
        followerOpen = Boolean(got.page.next)
      }
    }
    if (followingOpen && !overPlatformBudget(run)) {
      const got = await fetchPage(
        run,
        directionSource(run, handle, "following"),
        followingCursor
      )
      if (!got.page) {
        failure = got.error
        followingOpen = false
      } else {
        following.push(...got.page.accounts)
        followingCursor = got.page.next
        followingOpen = Boolean(got.page.next)
      }
    }
  }

  const picked = selectAccounts(
    followers,
    following,
    mutualsOnly(),
    run.maxPerList
  )
  const links = picked.map((link) => ({
    ...link,
    strength: strengthOf(link.type),
  }))
  if (!links.length && failure)
    return { links: [], error: failure, sampled: false }
  return { links, error: null, sampled: followersAreSample }
}

async function readLinkedin(
  run: Run,
  profileUrl: string
): Promise<{ links: Link[]; error: string | null; sampled: boolean }> {
  const followers = await readList(
    run,
    listSource(
      run,
      "harvestapi.linkedin.profile.search",
      (cursor) => ({ followerOf: profileUrl, page: cursor ?? "1" }),
      parseLinkedin
    ),
    run.maxPerList
  )
  if (followers.error)
    return { links: [], error: followers.error, sampled: false }
  return {
    links: followers.accounts.map((account) => ({
      account,
      type: "follower" as const,
      strength: LINKEDIN_STRENGTH,
    })),
    error: null,
    sampled: false,
  }
}

/** Most Instagram contacts whose profile is opened in one import. */
const MAX_CONTACT_PROFILES = 100
const PROFILE_CONCURRENCY = 4
const SUMMARY_MAX = 400

/**
 * A follower list gives Instagram contacts as a handle and a name only, which is nothing to
 * judge them on. Open each new contact's profile for their bio, website and size, so they can
 * be searched like anyone else. Contacts that already have a bio are not paid for again.
 */
async function enrichInstagramContacts(
  run: Run,
  links: Link[]
): Promise<Link[]> {
  if (!links.length) return links
  const handles = links.map((l) => `instagram:${l.account.handle}`)
  const known = await withTenant(run.tenantId, async (db) =>
    db
      .select({ providerId: personIdentities.providerId })
      .from(personIdentities)
      .innerJoin(people, eq(people.id, personIdentities.personId))
      .where(
        and(
          eq(personIdentities.tenantId, run.tenantId),
          inArray(personIdentities.providerId, handles),
          isNotNull(people.summary)
        )
      )
  )
  const have = new Set(known.map((k) => k.providerId))
  const todo = links
    .filter((l) => !have.has(`instagram:${l.account.handle}`))
    .slice(0, MAX_CONTACT_PROFILES)

  let next = 0
  const worker = async () => {
    while (next < todo.length && !overPlatformBudget(run)) {
      const link = todo[next++]!
      const opened = await fetchInstagramProfile({
        tenantId: run.tenantId,
        tenantSlug: run.tenantSlug,
        handle: link.account.handle,
        feature: "social-import",
      })
      run.costMicro += opened.costMicro
      if (!opened.profile) continue
      link.account.name = opened.profile.name ?? link.account.name
      link.account.bio = profileSummary(opened.profile).slice(0, SUMMARY_MAX)
    }
  }
  await Promise.all(Array.from({ length: PROFILE_CONCURRENCY }, worker))
  return links
}

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

/**
 * Replace the employee's edges on X or Instagram with the accounts we just read: those lists
 * are read in full, so what is missing has been unfollowed. LinkedIn only gives a sample of
 * followers, so each read adds to what is there and nothing is removed.
 */
async function saveLinks(
  tenantId: string,
  employeeId: string,
  platform: SocialPlatform,
  ownHandle: string,
  links: Link[],
  limit: number
): Promise<number> {
  return withTenant(tenantId, async (db) => {
    if (platform !== "linkedin")
      await db
        .delete(relationshipEdges)
        .where(
          and(
            eq(relationshipEdges.tenantId, tenantId),
            eq(relationshipEdges.ownerPersonId, employeeId),
            eq(relationshipEdges.platform, platform)
          )
        )

    let saved = 0
    for (const { account, type, strength } of links) {
      if (account.handle === ownHandle) continue
      const person = await upsertPerson(db, tenantId, {
        name: account.name,
        title: account.title,
        summary: account.bio,
        identity: {
          provider: platform,
          providerId: `${platform}:${account.handle}`,
          handle: account.handle,
          url: account.url,
        },
        location: account.location,
      })
      if (person.id === employeeId) continue
      await db
        .insert(relationshipEdges)
        .values({
          tenantId,
          ownerPersonId: employeeId,
          targetPersonId: person.id,
          platform,
          relationshipType: type,
          strengthScore: strength,
        })
        .onConflictDoUpdate({
          target: [
            relationshipEdges.tenantId,
            relationshipEdges.ownerPersonId,
            relationshipEdges.targetPersonId,
            relationshipEdges.platform,
            relationshipEdges.relationshipType,
          ],
          set: {
            strengthScore: strength,
            updatedAt: new Date(),
          },
        })
      saved++
    }
    await db.execute(sql`
      delete from relationship_edges
      where id in (
        select id from relationship_edges
        where tenant_id = ${tenantId}::uuid
          and owner_person_id = ${employeeId}::uuid
          and platform = ${platform}
        order by updated_at desc, id desc
        offset ${limit}
      )
    `)
    return saved
  })
}

export async function importEmployeeNetwork(params: {
  tenantId: string
  tenantSlug: string
  clientId: string
  employeeId: string
}): Promise<SocialImportResult> {
  const fail = (message: string): SocialImportResult => ({
    ok: false,
    message,
    platforms: [],
    saved: 0,
    costMicro: 0,
  })
  if (!tregConfigured())
    return fail("treg is not configured. Set TREG_API_KEY in .env and restart.")

  const settings = await getSocialSettings(params.tenantId)
  if (!settings.platforms.length)
    return fail("No networks are turned on. Choose some in Settings.")

  const employee = await withTenant(params.tenantId, async (db) => {
    await assertClient(db, params.tenantId, params.clientId)
    const [row] = await db
      .select({ id: people.id, name: people.name })
      .from(people)
      .where(
        and(
          eq(people.tenantId, params.tenantId),
          eq(people.id, params.employeeId),
          eq(people.companyId, params.clientId)
        )
      )
      .limit(1)
    return row ?? null
  })
  if (!employee) throw new ClientError("Employee not found", 404)

  let socials = await readSocials(params.tenantId, params.employeeId)
  const run: Run = {
    tenantId: params.tenantId,
    tenantSlug: params.tenantSlug,
    employeeId: params.employeeId,
    maxPerList: settings.maxPerList,
    costMicro: 0,
    budgetStart: 0,
  }

  // Only a name is needed to add someone: find the accounts we are missing first.
  const lookup = await findAccounts({
    tenantId: params.tenantId,
    tenantSlug: params.tenantSlug,
    clientId: params.clientId,
    employeeId: params.employeeId,
    platforms: settings.platforms,
    have: socials,
  })
  run.costMicro += lookup.costMicro
  if (Object.keys(lookup.found).length)
    socials = await setEmployeeSocials(
      params.tenantId,
      params.clientId,
      params.employeeId,
      lookup.found
    )
  const found = SOCIAL_PLATFORMS.filter((p) => lookup.found[p])
  const notes = lookup.notes.join(" ")

  const platforms: SocialImportResult["platforms"] = []
  for (const platform of SOCIAL_PLATFORMS) {
    if (!settings.platforms.includes(platform)) continue
    const account = socials[platform]
    if (!account) {
      platforms.push({
        platform,
        status: "skipped",
        saved: 0,
        message: `No ${PLATFORM_LABEL[platform]} account added.`,
      })
      continue
    }

    if (platform === "linkedin" && settings.mutualOnly) {
      platforms.push({
        platform,
        status: "skipped",
        saved: 0,
        message:
          "LinkedIn only lists people who follow them, not who they follow, so a mutual cannot be checked.",
      })
      continue
    }

    run.budgetStart = run.costMicro
    const read =
      platform === "linkedin"
        ? await readLinkedin(run, profileUrl("linkedin", account))
        : await readTwoWay(run, platform, account, settings.mutualOnly)
    if (read.error) {
      platforms.push({
        platform,
        status: "error",
        saved: 0,
        message: read.error,
      })
      continue
    }

    const links =
      platform === "instagram"
        ? await enrichInstagramContacts(run, read.links)
        : read.links
    const saved = await saveLinks(
      params.tenantId,
      params.employeeId,
      platform,
      account,
      links,
      run.maxPerList
    )
    platforms.push({
      platform,
      status: "imported",
      saved,
      message: read.sampled
        ? "Follower list was only a sample, so mutuals could not be checked."
        : platform === "linkedin"
          ? `${saved} followers.`
          : settings.mutualOnly
            ? `${saved} mutual follows.`
            : `${saved} accounts.`,
    })
  }

  const saved = platforms.reduce((n, p) => n + p.saved, 0)
  const failed = platforms.filter((p) => p.status === "error")
  const imported = platforms.some((p) => p.status === "imported")
  const detail = platforms
    .filter((p) => p.status !== "skipped")
    .map((p) => `${PLATFORM_LABEL[p.platform]}: ${p.message}`)
    .join(" ")
  const message = [
    found.length
      ? `Found ${found.map((p) => `${PLATFORM_LABEL[p]} (${socials[p]})`).join(", ")}.`
      : null,
    detail,
    notes || (imported ? null : "No accounts to read yet."),
  ]
    .filter(Boolean)
    .join(" ")
  return {
    ok: imported && !failed.length,
    message: `${employee.name ?? "Employee"}: ${message}`,
    platforms,
    saved,
    costMicro: run.costMicro,
  }
}
