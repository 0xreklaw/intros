import { defineConfig } from "drizzle-kit"
import { migrationDatabaseUrl } from "./src/config"

export default defineConfig({
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url: migrationDatabaseUrl },
  strict: true,
  verbose: true,
})
