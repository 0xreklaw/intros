import "dotenv/config"
import { z } from "zod"

/** An env var that may be left empty (`KEY=`) to mean "not set". */
const optional = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined)

const envSchema = z.object({
  /** The app's connection. Prefer Neon's pooled URL (`-pooler`) for request traffic. */
  DATABASE_URL: z
    .string()
    .default("postgresql://intros_app:intros_app@localhost:5433/intros"),
  /**
   * Direct (non-pooler) URL from `neon deploy` / `neon env pull`.
   * Prefer this for migrations, dumps, and session-scoped SQL.
   */
  DATABASE_URL_UNPOOLED: optional,
  /**
   * Owner role for migrations only. Falls back to DATABASE_URL_UNPOOLED, then DATABASE_URL.
   * On Neon, leave empty so migrations use the direct URL.
   */
  MIGRATION_DATABASE_URL: optional,

  /**
   * S3-compatible storage for raw API responses. Leave unset to skip the archive.
   * The app still runs: people, edges and costs are in Postgres.
   */
  S3_ENDPOINT: optional,
  S3_REGION: z.string().default("auto"),
  S3_ACCESS_KEY_ID: optional,
  S3_SECRET_ACCESS_KEY: optional,
  S3_BUCKET: optional,
  S3_FORCE_PATH_STYLE: z
    .string()
    .default("true")
    .transform((v) => v === "true" || v === "1"),

  /** treg org-scoped token (X-Treg-Token). Unset turns off every paid lookup. */
  TREG_API_KEY: optional,
  TREG_BASE_URL: z.string().default("https://treg.to"),

  /** OpenRouter reads and judges people. Unset turns search off. */
  OPENROUTER_API_KEY: optional,
  OPENROUTER_MODEL: z.string().default("openai/gpt-4o-mini"),
  /** Model for the review agent (needs tool calling). Defaults to OPENROUTER_MODEL. */
  OPENROUTER_AGENT_MODEL: optional,
  OPENROUTER_BASE_URL: z.string().default("https://openrouter.ai/api/v1"),

  /** The workspace the app shows. There are no user accounts, so one workspace serves everyone. */
  APP_TENANT_SLUG: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]*$/, "lowercase letters, digits, . _ -")
    .default("default"),
  /** Name of the workspace, used when it is first created. */
  APP_TENANT_NAME: z.string().trim().min(1).default("My team"),
  /**
   * Password for the whole app. The website asks for it on the page.
   * Agents send `Authorization: Bearer`, or, when a client can only store a URL,
   * `https://<host>/mcp?token=<password>`. Required in production.
   */
  APP_PASSWORD: optional,
  /**
   * When set, long work (network imports, rating and review) is written to
   * `jobs` and a separate worker runs it. The web process only reads. Set this
   * on Vercel.
   */
  WORK_QUEUE: z
    .string()
    .optional()
    .transform((v) => v === "1" || v === "true"),
})

const parsed = envSchema.parse(process.env)

/** Connection used by `db:migrate` / drizzle-kit: direct URL first, then pooled. */
export const migrationDatabaseUrl =
  parsed.MIGRATION_DATABASE_URL ??
  parsed.DATABASE_URL_UNPOOLED ??
  parsed.DATABASE_URL

export const env = parsed
