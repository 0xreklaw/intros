import pg from "pg"

const { Pool } = pg

/** Neon encrypts every connection. Node would otherwise try to verify a CA it does not have. */
export function sslFor(
  connectionString: string
): { rejectUnauthorized: false } | undefined {
  try {
    const host = new URL(connectionString).hostname
    if (host === "neon.tech" || host.endsWith(".neon.tech"))
      return { rejectUnauthorized: false }
  } catch {
    return undefined
  }
  return undefined
}

/**
 * One connection per serverless instance. A pool of 10 on every Vercel isolate,
 * or on Neon's pooler, exhausts Postgres once many people are open at once.
 */
function poolMax(connectionString: string, max: number | undefined): number {
  if (max !== undefined) return max
  if (process.env.VERCEL || connectionString.includes("-pooler.")) return 1
  return 10
}

/**
 * Neon URLs ship `sslmode=require`. Upcoming `pg` treats that as verify-full and
 * warns; `uselibpqcompat=true` keeps today's require semantics without the noise.
 */
function neonConnectionString(connectionString: string): string {
  if (!sslFor(connectionString)) return connectionString
  try {
    const url = new URL(connectionString)
    if (!url.searchParams.has("uselibpqcompat")) {
      url.searchParams.set("uselibpqcompat", "true")
    }
    return url.toString()
  } catch {
    return connectionString
  }
}

export function createPgPool(connectionString: string, max?: number): pg.Pool {
  const url = neonConnectionString(connectionString)
  return new Pool({
    connectionString: url,
    max: poolMax(url, max),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: sslFor(url),
  })
}
