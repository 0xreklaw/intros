import { sql } from "drizzle-orm"
import { findReferrals } from "../clients/finder"
import { db, withTenant } from "../db/client"
import { tregShouldRetryMessage } from "../enrichment/treg"
import { enqueue, latestJob } from "./queue"

/**
 * Whether the worker should queue a default rating. An active job is already
 * doing it. A failed job stays failed until someone asks again, so a sweep
 * cannot retry the same error forever.
 */
export function shouldScheduleScore(input: {
  pending: number
  reviewPending: boolean
  active: boolean
  failed: boolean
}): boolean {
  if (input.active || input.failed) return false
  return input.pending > 0 || input.reviewPending
}

/** How many times a dropped import is put back before it is left alone. */
export const IMPORT_RETRY_LIMIT = 3

/**
 * A treg timeout or a saturated pool is put back in the queue. Anything else,
 * including a read that came back with nobody, stays as it finished.
 */
export function shouldRetryImport(input: {
  message: string
  recentFailures: number
}): boolean {
  if (input.recentFailures >= IMPORT_RETRY_LIMIT) return false
  return tregShouldRetryMessage(input.message)
}

function rowsOf<T>(result: { rows?: T[] } | T[]): T[] {
  return Array.isArray(result) ? result : (result.rows ?? [])
}

/** How many clients one idle pass will look at. */
const SWEEP_LIMIT = 20

/**
 * Queue the default search for clients whose networks are read but not yet
 * rated or reviewed. Nothing is queued while a rating is already active, or
 * after one has failed.
 */
export async function scheduleOutstanding(): Promise<number> {
  // People and edges are hidden unless the tenant is set. Jobs are not.
  const tenants = await db.execute<{ id: string; slug: string }>(
    sql`select id, slug from tenants`
  )

  let queued = 0
  for (const tenant of rowsOf(tenants)) {
    if (queued >= SWEEP_LIMIT) break
    const clients = await withTenant(tenant.id, async (tx) =>
      tx.execute<{ client_id: string }>(sql`
        select distinct emp.company_id as client_id
        from people emp
        join companies c on c.id = emp.company_id and c.is_client
        join relationship_edges e
          on e.owner_person_id = emp.id and e.tenant_id = emp.tenant_id
        where not exists (
          select 1 from jobs j
          where j.tenant_id = emp.tenant_id
            and j.kind = 'score'
            and j.client_id = emp.company_id
            and coalesce(j.query, '') = ''
            and j.status in ('queued', 'running')
        )
        limit ${SWEEP_LIMIT - queued}
      `)
    )

    for (const row of rowsOf(clients)) {
      const latest = await latestJob({
        tenantId: tenant.id,
        kind: "score",
        clientId: row.client_id,
        query: null,
      })
      const active = latest?.status === "queued" || latest?.status === "running"
      const failed = latest?.status === "error"
      if (active || failed) continue

      const snapshot = await findReferrals({
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        clientId: row.client_id,
        score: false,
        results: false,
      })
      if (
        !shouldScheduleScore({
          pending: snapshot.pending,
          reviewPending: snapshot.reviewPending,
          active: false,
          failed: false,
        })
      )
        continue

      await enqueue({
        tenantId: tenant.id,
        kind: "score",
        clientId: row.client_id,
        query: null,
      })
      queued++
    }
  }
  return queued
}
