import { notFound } from "next/navigation"
import { ClientView } from "@/components/client-view"
import { findReferrals } from "@/src/clients/finder"
import { getClientDetail } from "@/src/clients/service"
import { env } from "@/src/config"
import { latestJob } from "@/src/jobs/queue"
import { getAppTenant } from "@/src/web/tenant"

export const dynamic = "force-dynamic"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function ClientRoute({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const tenant = await getAppTenant()
  if (!UUID.test(id)) notFound()

  const detail = await getClientDetail(tenant.id, id)
  if (!detail) notFound()

  // Saved judgements only, so the page opens at once. The worker rates and
  // reviews on its own. This request only reports whether that job is active.
  const initial = await findReferrals({
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    clientId: id,
    score: false,
  })
  const job = env.WORK_QUEUE
    ? await latestJob({
        tenantId: tenant.id,
        kind: "score",
        clientId: id,
        query: null,
      })
    : null
  const running = job?.status === "queued" || job?.status === "running"
  return (
    <ClientView
      detail={detail}
      initial={{
        ...initial,
        automatic: env.WORK_QUEUE,
        queued: running,
        jobAt: job?.at ?? null,
        error:
          job?.status === "error"
            ? (job.error ?? "Rating failed.")
            : initial.error,
      }}
    />
  )
}
