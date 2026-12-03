import { sql } from "drizzle-orm"
import { db } from "../db/client"
import type { JobKind, JobStatus } from "../db/schema/jobs"

export interface Job {
  id: string
  tenantId: string
  kind: JobKind
  clientId: string
  employeeId: string | null
  query: string | null
  /** Which claim this worker holds. A newer claim belongs to someone else. */
  attempt: number
}

export interface JobState {
  status: JobStatus
  error: string | null
  /** When this attempt last showed it was alive, or when it finished. */
  at: string | null
}

/** Thrown when this worker's claim was replaced. The new owner finishes the job. */
export class LostClaim extends Error {
  constructor() {
    super("This job was handed to another worker")
    this.name = "LostClaim"
  }
}

/** A worker that has not checked in for this long is treated as dead. */
export const STALE_MINUTES = 5

function rowsOf<T>(result: { rows?: T[] } | T[]): T[] {
  return Array.isArray(result) ? result : (result.rows ?? [])
}

function stamp(value: Date | string | null): string | null {
  if (!value) return null
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString()
}

/**
 * One active job per network import, and one per search. A second click while
 * the first is still queued does not start a second copy.
 *
 * The conflict target is written as literals so it matches `jobs_one_active`.
 * A bound parameter in that expression does not match the index, and insert throws.
 */
export async function enqueue(job: {
  tenantId: string
  kind: JobKind
  clientId: string
  employeeId?: string | null
  query?: string | null
}): Promise<void> {
  await db.execute(sql`
    insert into jobs (tenant_id, kind, client_id, employee_id, query)
    values (
      ${job.tenantId}::uuid,
      ${job.kind},
      ${job.clientId}::uuid,
      ${job.employeeId ?? null}::uuid,
      ${job.query ?? null}
    )
    on conflict (
      tenant_id,
      kind,
      client_id,
      (coalesce(employee_id, '00000000-0000-0000-0000-000000000000'::uuid)),
      (coalesce(query, ''))
    )
    where status in ('queued', 'running')
    do nothing
  `)
}

/** The newest job for this import or search, so the page can tell running from failed. */
export async function latestJob(job: {
  tenantId: string
  kind: JobKind
  clientId: string
  employeeId?: string | null
  query?: string | null
}): Promise<JobState | null> {
  const result = await db.execute<{
    status: JobStatus
    error: string | null
    started_at: Date | string | null
    finished_at: Date | string | null
  }>(sql`
    select status, error, started_at, finished_at
    from jobs
    where tenant_id = ${job.tenantId}::uuid
      and kind = ${job.kind}
      and client_id = ${job.clientId}::uuid
      and coalesce(employee_id, '00000000-0000-0000-0000-000000000000'::uuid)
        = coalesce(${job.employeeId ?? null}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
      and coalesce(query, '') = coalesce(${job.query ?? null}, '')
    order by created_at desc
    limit 1
  `)
  const row = rowsOf(result)[0]
  if (!row) return null
  return {
    status: row.status,
    error: row.error,
    at: stamp(row.started_at ?? row.finished_at),
  }
}

/** A worker that died mid-job is picked up again. Live workers refresh started_at. */
export async function releaseStale(
  olderThanMinutes = STALE_MINUTES
): Promise<void> {
  await db.execute(sql`
    update jobs
    set status = 'queued', started_at = null
    where status = 'running'
      and started_at < now() - make_interval(mins => ${olderThanMinutes})
  `)
}

export async function claim(): Promise<Job | null> {
  // FOR UPDATE is not allowed in a subquery. The CTE is the form Postgres accepts.
  const result = await db.execute<{
    id: string
    tenant_id: string
    kind: JobKind
    client_id: string
    employee_id: string | null
    query: string | null
    attempt: number
  }>(sql`
    with next as (
      select id from jobs
      where status = 'queued'
      order by (kind = 'score') desc, created_at
      for update skip locked
      limit 1
    )
    update jobs
    set status = 'running',
        started_at = now(),
        error = null,
        attempt = jobs.attempt + 1
    from next
    where jobs.id = next.id
    returning jobs.id, jobs.tenant_id, jobs.kind, jobs.client_id,
      jobs.employee_id, jobs.query, jobs.attempt
  `)
  const row = rowsOf(result)[0]
  if (!row) return null
  return {
    id: row.id,
    tenantId: row.tenant_id,
    kind: row.kind,
    clientId: row.client_id,
    employeeId: row.employee_id,
    query: row.query,
    attempt: Number(row.attempt),
  }
}

export async function touch(id: string, attempt: number): Promise<void> {
  const result = await db.execute<{ id: string }>(sql`
    update jobs
    set started_at = now()
    where id = ${id}::uuid
      and attempt = ${attempt}
      and status = 'running'
    returning id
  `)
  if (!rowsOf(result).length) throw new LostClaim()
}

/** Import failures for this person in the last six hours, including the one just written. */
export async function recentImportFailures(job: {
  tenantId: string
  clientId: string
  employeeId: string
}): Promise<number> {
  const result = await db.execute<{ n: number }>(sql`
    select count(*)::int as n
    from jobs
    where tenant_id = ${job.tenantId}::uuid
      and kind = 'import'
      and client_id = ${job.clientId}::uuid
      and employee_id = ${job.employeeId}::uuid
      and status = 'error'
      and finished_at > now() - interval '6 hours'
  `)
  return Number(rowsOf(result)[0]?.n ?? 0)
}

export async function finish(
  id: string,
  attempt: number,
  error: string | null
): Promise<void> {
  await db.execute(sql`
    update jobs
    set status = ${error ? "error" : "done"},
        error = ${error},
        finished_at = now()
    where id = ${id}::uuid
      and attempt = ${attempt}
      and status = 'running'
  `)
}
