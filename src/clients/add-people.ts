import { and, eq, sql } from "drizzle-orm"
import { env } from "../config"
import { withTenant } from "../db/client"
import { companies, people } from "../db/schema/index"
import { recordCall, tregCall, tregConfigured } from "../enrichment/index"
import { enqueue } from "../jobs/queue"
import { text } from "./parse"
import { pickPersonHit, sameCompany, type PersonHit } from "./names"
import {
  ClientError,
  assertClient,
  extractRows,
  linkedinSlug,
  mapTregPerson,
  upsertPerson,
  ensureClient,
} from "./service"
import { importEmployeeNetwork } from "./social"

/**
 * Add people by name. A company you name is created as a client when it is new,
 * and the person is added to it. With no company, someone already at one client
 * stays there; otherwise their current company is looked up and added with them.
 * Each person then starts the usual network read.
 */

const MAX_PEOPLE = 50

export interface PersonRequest {
  name: string
  /** Use this company, creating it as a client when it is new. */
  company?: string | null
  /** Add them to this client. */
  clientId?: string | null
}

export interface AddedPerson {
  name: string
  ok: boolean
  message: string
  clientId: string | null
  clientName: string | null
  companyCreated: boolean
  employeeId: string | null
  employeeCreated: boolean
  queued: boolean
  costMicro: number
}

interface Placement {
  employeeId: string
  clientId: string
  clientName: string
}

function hitsFrom(body: unknown): PersonHit[] {
  const rows = extractRows(body) ?? []
  return rows.flatMap((row) => {
    const person = mapTregPerson(row)
    if (!person.name) return []
    const company =
      text(row.company) ??
      text(row.company_name) ??
      text(row.companyName) ??
      text(row.organization) ??
      null
    return [
      {
        name: person.name,
        title: person.title,
        company,
        linkedin: person.linkedin,
      },
    ]
  })
}

async function placements(
  tenantId: string,
  name: string
): Promise<Placement[]> {
  return withTenant(tenantId, async (db) => {
    const rows = await db
      .select({
        employeeId: people.id,
        clientId: companies.id,
        clientName: companies.name,
      })
      .from(people)
      .innerJoin(companies, eq(people.companyId, companies.id))
      .where(
        and(
          eq(people.tenantId, tenantId),
          eq(companies.tenantId, tenantId),
          eq(companies.isClient, true),
          sql`lower(trim(${people.name})) = lower(${name})`
        )
      )
    return rows
  })
}

async function clientNames(tenantId: string): Promise<string[]> {
  return withTenant(tenantId, async (db) => {
    const rows = await db
      .select({ name: companies.name })
      .from(companies)
      .where(
        and(eq(companies.tenantId, tenantId), eq(companies.isClient, true))
      )
    return rows.map((row) => row.name)
  })
}

async function lookup(
  tenantId: string,
  tenantSlug: string,
  name: string,
  company: string | null
): Promise<{ hit: PersonHit | null; costMicro: number; error: string | null }> {
  if (!tregConfigured()) {
    return {
      hit: null,
      costMicro: 0,
      error:
        "treg is not configured, so the company could not be found. Name the company.",
    }
  }
  const known = company ? [] : await clientNames(tenantId)
  const result = await tregCall({
    toolId: "treg.people.search",
    body: { q: name, limit: 5 },
    tenantSlug,
    feature: "add-people",
    maxCostUsd: 0.08,
  })
  const rows = result.ok ? hitsFrom(result.body) : []
  const hit = result.ok
    ? pickPersonHit(name, rows, { company, knownCompanies: known })
    : null
  await recordCall({
    tenantId,
    toolId: "treg.people.search",
    result,
    outcome: !result.ok ? "error" : hit ? "hit" : "miss",
  })
  return {
    hit,
    costMicro: result.costMicro,
    error: result.ok ? null : (result.error ?? "The person search failed."),
  }
}

function fullName(name: string): boolean {
  return name.trim().split(/\s+/).length >= 2
}

export async function addPeople(params: {
  tenantId: string
  tenantSlug: string
  people: PersonRequest[]
  /** Read each person's network. Defaults to yes. */
  start?: boolean
}): Promise<{ results: AddedPerson[]; costMicro: number }> {
  if (params.people.length > MAX_PEOPLE)
    throw new ClientError(`Add at most ${MAX_PEOPLE} people at once.`, 400)

  const results: AddedPerson[] = []
  let costMicro = 0

  for (const request of params.people) {
    const name = request.name.trim()
    const companyHint = request.company?.trim() || null
    const clientId = request.clientId ?? null
    try {
      const added = await addOne({
        tenantId: params.tenantId,
        tenantSlug: params.tenantSlug,
        name,
        companyHint,
        clientId,
        start: params.start !== false,
      })
      costMicro += added.costMicro
      results.push(added)
    } catch (err) {
      const message =
        err instanceof ClientError
          ? err.message
          : "Something went wrong adding this person."
      results.push({
        name,
        ok: false,
        message,
        clientId: null,
        clientName: null,
        companyCreated: false,
        employeeId: null,
        employeeCreated: false,
        queued: false,
        costMicro: 0,
      })
    }
  }

  return { results, costMicro }
}

async function addOne(params: {
  tenantId: string
  tenantSlug: string
  name: string
  companyHint: string | null
  clientId: string | null
  start: boolean
}): Promise<AddedPerson> {
  const blank = (message: string): AddedPerson => ({
    name: params.name,
    ok: false,
    message,
    clientId: null,
    clientName: null,
    companyCreated: false,
    employeeId: null,
    employeeCreated: false,
    queued: false,
    costMicro: 0,
  })

  if (!params.name) return blank("A name is required.")
  if (!params.companyHint && !params.clientId && !fullName(params.name))
    return blank(`Use a full name for ${params.name}, or name their company.`)

  let costMicro = 0
  let title: string | null = null
  let linkedin: string | null = null
  let companyName = params.companyHint
  let existing: Placement | null = null

  if (!params.clientId && !params.companyHint) {
    const found = await placements(params.tenantId, params.name)
    if (found.length === 1) existing = found[0]!
    else if (found.length > 1) {
      const looked = await lookup(
        params.tenantId,
        params.tenantSlug,
        params.name,
        null
      )
      costMicro += looked.costMicro
      const match = looked.hit?.company
        ? found.filter((row) =>
            sameCompany(row.clientName, looked.hit!.company!)
          )
        : []
      if (match.length === 1) existing = match[0]!
      else {
        const names = found.map((row) => row.clientName).join(", ")
        return {
          ...blank(
            `${params.name} is at ${names}. Name the company to add them there.`
          ),
          costMicro,
        }
      }
    }
  }

  if (!existing && !params.clientId && !companyName) {
    const looked = await lookup(
      params.tenantId,
      params.tenantSlug,
      params.name,
      null
    )
    costMicro += looked.costMicro
    if (!looked.hit?.company) {
      return {
        ...blank(
          looked.error ??
            `Couldn't find ${params.name}'s current company. Name the company.`
        ),
        costMicro,
      }
    }
    companyName = looked.hit.company
    title = looked.hit.title
    linkedin = looked.hit.linkedin
  }

  const saved = await withTenant(params.tenantId, async (db) => {
    let client: { id: string; name: string }
    let companyCreated = false
    if (params.clientId) {
      const row = await assertClient(db, params.tenantId, params.clientId)
      client = { id: row.id, name: row.name }
    } else if (existing) {
      client = { id: existing.clientId, name: existing.clientName }
    } else {
      const row = await ensureClient(db, params.tenantId, {
        name: companyName!,
      })
      client = { id: row.id, name: row.name }
      companyCreated = row.created
    }

    const slug = linkedin ? linkedinSlug(linkedin) : null
    const person = await upsertPerson(db, params.tenantId, {
      name: params.name,
      title,
      companyId: client.id,
      identity: slug
        ? {
            provider: "linkedin",
            providerId: slug,
            handle: slug,
            url: linkedin,
          }
        : undefined,
    })
    return { client, companyCreated, person }
  })

  let queued = false
  let readNote: string | null = null
  if (params.start) {
    try {
      if (env.WORK_QUEUE) {
        await enqueue({
          tenantId: params.tenantId,
          kind: "import",
          clientId: saved.client.id,
          employeeId: saved.person.id,
        })
        queued = true
      } else {
        const imported = await importEmployeeNetwork({
          tenantId: params.tenantId,
          tenantSlug: params.tenantSlug,
          clientId: saved.client.id,
          employeeId: saved.person.id,
        })
        if (!imported.ok) readNote = imported.message
      }
    } catch (err) {
      readNote =
        err instanceof ClientError
          ? err.message
          : "They were added. Reading who they know failed."
    }
  }

  const placed = saved.person.created
    ? `Added ${params.name} at ${saved.client.name}`
    : `${params.name} is already at ${saved.client.name}`
  const fresh = saved.companyCreated ? " This company is a new client." : ""
  const reading = !params.start
    ? ""
    : readNote
      ? ` ${readNote}`
      : " Reading who they know."

  return {
    name: params.name,
    ok: true,
    message: `${placed}.${fresh}${reading}`.replace("..", "."),
    clientId: saved.client.id,
    clientName: saved.client.name,
    companyCreated: saved.companyCreated,
    employeeId: saved.person.id,
    employeeCreated: saved.person.created,
    queued,
    costMicro,
  }
}
