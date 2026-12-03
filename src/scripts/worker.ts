import { eq } from "drizzle-orm"
import { findReferrals } from "../clients/finder"
import { scrapeCompanyNetworks } from "../clients/start-scrape"
import { importEmployeeNetwork } from "../clients/social"
import { db } from "../db/client"
import { tenants } from "../db/schema/index"
import { scoreAction } from "../jobs/progress"
import {
  claim,
  enqueue,
  finish,
  LostClaim,
  recentImportFailures,
  releaseStale,
  touch,
  type Job,
} from "../jobs/queue"
import { scheduleOutstanding, shouldRetryImport } from "../jobs/schedule"
import { runMigrations } from "./migrate"

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** How often a long import proves the worker is still alive. */
const HEARTBEAT_MS = 20_000
/** People rated per pass. Eight batches of 25, two waves at the concurrency below. */
const SCORE_LIMIT = 400
const SCORE_CONCURRENCY = 8

/**
 * Drain `jobs`. Run this on Railway (`npm run worker`). The Vercel app only
 * enqueues, because a network read or a few thousand ratings outlive a web
 * request. A finished import queues the default rating, which reviews the
 * best matches before it completes. Scores and edges are saved as they go,
 * so a restart continues. The website and MCP read those saved rows.
 */

/** How often an idle worker looks for clients that still need a rating. */
const SWEEP_MS = 20_000
/** Breathing room after treg drops a call, before that import is queued again. */
const IMPORT_RETRY_PAUSE_MS = 15_000

async function slugOf(tenantId: string): Promise<string> {
  const [row] = await db
    .select({ slug: tenants.slug })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1)
  if (!row) throw new Error("Workspace for this job no longer exists")
  return row.slug
}

function heartbeats(job: Job): { lost: () => boolean; stop: () => void } {
  let lostClaim = false
  const timer = setInterval(() => {
    touch(job.id, job.attempt).catch((err) => {
      if (err instanceof LostClaim) lostClaim = true
      else console.error("Heartbeat failed:", (err as Error).message)
    })
  }, HEARTBEAT_MS)
  timer.unref?.()
  return {
    lost: () => lostClaim,
    stop: () => clearInterval(timer),
  }
}

async function runScore(job: Job, tenantSlug: string): Promise<void> {
  let reviewing = false
  let previous: number | null = null
  for (let step = 0; step < 500; step++) {
    const result = await findReferrals({
      tenantId: job.tenantId,
      tenantSlug,
      clientId: job.clientId,
      query: job.query,
      score: true,
      review: reviewing,
      results: false,
      scoreLimit: SCORE_LIMIT,
      concurrency: SCORE_CONCURRENCY,
    })
    await touch(job.id, job.attempt)
    const action = scoreAction({
      error: result.error,
      pending: result.pending,
      previousPending: previous,
      reviewPending: result.reviewPending,
      reviewing,
    })
    if (action === "failed") throw new Error(result.error ?? "Rating failed")
    if (action === "stuck")
      throw new Error(
        "A rating pass made no progress, so it stopped instead of repeating."
      )
    if (action === "done") return
    if (action === "review") reviewing = true
    else {
      // Facts can change during review, which puts people back in the unread pile.
      reviewing = false
      previous = result.pending
    }
  }
  throw new Error("Rating did not finish after 500 passes")
}

async function runImport(job: Job, tenantSlug: string): Promise<void> {
  if (!job.employeeId) throw new Error("Import job is missing the person")
  const result = await importEmployeeNetwork({
    tenantId: job.tenantId,
    tenantSlug,
    clientId: job.clientId,
    employeeId: job.employeeId,
  })
  if (!result.ok) throw new Error(result.message)
}

/** The default search. Rating runs ahead of other imports still in the queue. */
async function queueDefaultScore(tenantId: string, clientId: string) {
  try {
    await enqueue({
      tenantId,
      kind: "score",
      clientId,
      query: null,
    })
  } catch (err) {
    console.error("Could not queue rating:", (err as Error).message)
  }
}

async function run(job: Job): Promise<void> {
  const beat = heartbeats(job)
  try {
    const tenantSlug = await slugOf(job.tenantId)
    if (job.kind === "score") await runScore(job, tenantSlug)
    else {
      try {
        if (job.kind === "roster")
          await scrapeCompanyNetworks({
            tenantId: job.tenantId,
            tenantSlug,
            clientId: job.clientId,
          })
        else await runImport(job, tenantSlug)
      } finally {
        // A partial read still has people worth rating. The score job reviews too.
        await queueDefaultScore(job.tenantId, job.clientId)
      }
    }
    if (beat.lost()) throw new LostClaim()
  } finally {
    beat.stop()
  }
}

async function main() {
  await runMigrations()
  console.log("Worker ready.")
  let sweptAt = 0
  for (;;) {
    try {
      await releaseStale()
      const job = await claim()
      if (!job) {
        if (Date.now() - sweptAt >= SWEEP_MS) {
          sweptAt = Date.now()
          const queued = await scheduleOutstanding()
          if (queued) {
            console.log(`queued ${queued} rating${queued === 1 ? "" : "s"}`)
            continue
          }
        }
        await sleep(2000)
        continue
      }
      console.log(`${job.kind} ${job.clientId}`)
      try {
        await run(job)
        await finish(job.id, job.attempt, null)
        console.log(`${job.kind} done`)
      } catch (err) {
        if (err instanceof LostClaim) {
          console.error(
            `${job.kind} lost its claim; leaving it to the other worker`
          )
          continue
        }
        const message = (err as Error).message.slice(0, 500)
        console.error(`${job.kind} failed: ${message}`)
        await finish(job.id, job.attempt, message)
        if (job.kind === "import" && job.employeeId) {
          const recentFailures = await recentImportFailures({
            tenantId: job.tenantId,
            clientId: job.clientId,
            employeeId: job.employeeId,
          })
          if (shouldRetryImport({ message, recentFailures })) {
            console.log("treg dropped this import; it goes back in the queue")
            await sleep(IMPORT_RETRY_PAUSE_MS)
            await enqueue({
              tenantId: job.tenantId,
              kind: "import",
              clientId: job.clientId,
              employeeId: job.employeeId,
            })
          }
        }
      }
    } catch (err) {
      const cause = (err as { cause?: { message?: string } }).cause?.message
      console.error("Worker loop:", cause ?? (err as Error).message)
      await sleep(2000)
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
