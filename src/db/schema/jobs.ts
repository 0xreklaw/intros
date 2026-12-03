import { sql } from "drizzle-orm"
import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { tenants } from "./tenants"

export type JobKind = "score" | "import" | "roster"
export type JobStatus = "queued" | "running" | "done" | "error"

/**
 * Work the web process must not do itself: reading a network, or rating a
 * client's people. A worker claims rows with SKIP LOCKED, so several workers
 * can run without rating the same person twice.
 */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    kind: text("kind").$type<JobKind>().notNull(),
    clientId: uuid("client_id").notNull(),
    employeeId: uuid("employee_id"),
    /** Empty string is the default search. A custom search keeps its text. */
    query: text("query"),
    status: text("status").$type<JobStatus>().notNull().default("queued"),
    /** Bumped each time a worker claims the row, so a replaced worker cannot finish it. */
    attempt: integer("attempt").notNull().default(0),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("idx_jobs_queued")
      .on(t.createdAt)
      .where(sql`${t.status} = 'queued'`),
    uniqueIndex("jobs_one_active")
      .on(
        t.tenantId,
        t.kind,
        t.clientId,
        sql`coalesce(${t.employeeId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        sql`coalesce(${t.query}, '')`
      )
      .where(sql`${t.status} in ('queued', 'running')`),
  ]
)
