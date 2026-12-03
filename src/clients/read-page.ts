import { and, eq } from "drizzle-orm"
import { withTenant } from "../db/client"
import { mergeJson } from "../db/json"
import { companies, people } from "../db/schema/index"
import { factsText } from "../intelligence/brief"
import { pageAllowed, readPublicPage } from "./pages"
import { prospectFacts } from "./profiles"
import { list, text } from "./parse"

/**
 * Open a page linked from one person and keep what it says, so the next rating and the
 * written profile use the business itself rather than the short link.
 */

const MAX_SAVED = 4
const SAVED_CHARS = 1500

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "")
  } catch {
    return null
  }
}

export async function readPersonPage(params: {
  tenantId: string
  personId: string
  url: string
}): Promise<
  | { url: string; title: string | null; text: string; facts: string }
  | { error: string }
> {
  const row = await withTenant(params.tenantId, async (db) => {
    const [found] = await db
      .select({
        id: people.id,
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
      .where(
        and(
          eq(people.tenantId, params.tenantId),
          eq(people.id, params.personId)
        )
      )
      .limit(1)
    return found ?? null
  })
  if (!row) return { error: "That person is not on file." }

  const facts = prospectFacts(row)
  const known = factsText(facts)
  const opened = list(row.metadata?.pages).flatMap((p) => {
    const url = text(p.finalUrl) ?? text(p.url)
    const host = url ? hostOf(url) : null
    return host ? [host] : []
  })
  let asked: string
  try {
    asked = new URL(params.url.trim()).toString()
  } catch {
    return { error: "That is not a web address." }
  }
  if (!pageAllowed(known, opened, asked))
    return { error: "That link is not on this person." }

  let page: Awaited<ReturnType<typeof readPublicPage>>
  try {
    page = await readPublicPage(asked)
  } catch (err) {
    return { error: (err as Error).message }
  }

  const saved = {
    url: page.url,
    finalUrl: page.finalUrl,
    title: page.title,
    text: page.text.slice(0, SAVED_CHARS),
    fetchedAt: new Date().toISOString(),
  }
  const previous = list(row.metadata?.pages).flatMap((p) => {
    const url = text(p.finalUrl) ?? text(p.url)
    const body = text(p.text)
    if (!url || !body) return []
    return [
      {
        url: text(p.url) ?? url,
        finalUrl: url,
        title: text(p.title),
        text: body,
        fetchedAt: text(p.fetchedAt),
      },
    ]
  })
  const pages = [
    saved,
    ...previous.filter((p) => p.finalUrl !== saved.finalUrl),
  ].slice(0, MAX_SAVED)

  await withTenant(params.tenantId, (db) =>
    db
      .update(people)
      .set({
        metadata: mergeJson(people.metadata, { pages }),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(people.tenantId, params.tenantId),
          eq(people.id, params.personId)
        )
      )
  )

  const next = factsText(
    prospectFacts({ ...row, metadata: { ...(row.metadata ?? {}), pages } })
  )
  return { url: page.finalUrl, title: page.title, text: page.text, facts: next }
}
