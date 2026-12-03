import { sql } from "drizzle-orm"
import { withTenant } from "../db/client"
import { enqueue } from "./queue"

function rowsOf<T>(result: { rows?: T[] } | T[]): T[] {
  return Array.isArray(result) ? result : (result.rows ?? [])
}

/**
 * Queue the default rating for every client whose network has been read.
 * Called when the offer changes, so each client's ranking is redone.
 */
export async function queueDefaultScores(tenantId: string): Promise<number> {
  const clients = await withTenant(tenantId, async (tx) =>
    tx.execute<{ client_id: string }>(sql`
      select distinct emp.company_id as client_id
      from people emp
      join companies c on c.id = emp.company_id and c.is_client
      join relationship_edges e
        on e.owner_person_id = emp.id and e.tenant_id = emp.tenant_id
    `)
  )
  let queued = 0
  for (const row of rowsOf(clients)) {
    await enqueue({
      tenantId,
      kind: "score",
      clientId: row.client_id,
      query: null,
    })
    queued++
  }
  return queued
}
