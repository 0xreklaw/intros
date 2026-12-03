import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { drizzle } from "drizzle-orm/node-postgres"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import { createPgPool } from "../db/pool"
import { migrationDatabaseUrl } from "../config"

const root = join(dirname(fileURLToPath(import.meta.url)), "../..")

/** Apply pending migrations and row-level security. Safe to run on every boot. */
export async function runMigrations(): Promise<void> {
  const pool = createPgPool(migrationDatabaseUrl, 1)
  try {
    console.log("Running migrations...")
    await migrate(drizzle(pool), {
      migrationsFolder: join(root, "drizzle"),
    })
    console.log("Applying row-level security...")
    await pool.query(readFileSync(join(root, "src/db/rls.sql"), "utf8"))
    console.log("Migrations done.")
  } finally {
    await pool.end()
  }
}

const entry = process.argv[1]?.replaceAll("\\", "/") ?? ""
if (entry.endsWith("/src/scripts/migrate.ts")) {
  runMigrations().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
