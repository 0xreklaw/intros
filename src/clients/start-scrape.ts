import { env } from "../config"
import { enqueue } from "../jobs/queue"
import { getClientDetail, importEmployees } from "./service"
import { importEmployeeNetwork } from "./social"

/**
 * Adding a company or a person starts the read immediately. A company is looked
 * up for its people, then each person's network is read. One person starts
 * their own network read.
 */

export async function startPersonNetwork(params: {
  tenantId: string
  tenantSlug: string
  clientId: string
  employeeId: string
}): Promise<void> {
  if (env.WORK_QUEUE) {
    await enqueue({
      tenantId: params.tenantId,
      kind: "import",
      clientId: params.clientId,
      employeeId: params.employeeId,
    })
    return
  }
  await importEmployeeNetwork({
    tenantId: params.tenantId,
    tenantSlug: params.tenantSlug,
    clientId: params.clientId,
    employeeId: params.employeeId,
  })
}

/** Import who works at the company, then queue a network read for each of them. */
export async function scrapeCompanyNetworks(params: {
  tenantId: string
  tenantSlug: string
  clientId: string
}): Promise<void> {
  const imported = await importEmployees({
    tenantId: params.tenantId,
    tenantSlug: params.tenantSlug,
    clientId: params.clientId,
  })
  if (!imported.ok) throw new Error(imported.message)

  const detail = await getClientDetail(params.tenantId, params.clientId)
  for (const employee of detail?.employees ?? []) {
    await startPersonNetwork({
      tenantId: params.tenantId,
      tenantSlug: params.tenantSlug,
      clientId: params.clientId,
      employeeId: employee.id,
    })
  }
}

/** Queue the company read. No website means there is nobody to look up yet. */
export async function startCompanyScrape(params: {
  tenantId: string
  tenantSlug: string
  clientId: string
  domain: string | null
}): Promise<void> {
  if (!params.domain) return
  if (env.WORK_QUEUE) {
    await enqueue({
      tenantId: params.tenantId,
      kind: "roster",
      clientId: params.clientId,
    })
    return
  }
  await scrapeCompanyNetworks(params)
}
