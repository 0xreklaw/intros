import type { ReactNode } from "react"

import { AppNav } from "@/components/app-nav"
import { getAppTenant } from "@/src/web/tenant"

export const dynamic = "force-dynamic"

export default async function WorkspaceLayout({
  children,
}: {
  children: ReactNode
}) {
  const tenant = await getAppTenant()
  return (
    <div className="flex h-svh max-h-svh flex-col overflow-hidden">
      <AppNav tenantName={tenant.name} />
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {children}
      </main>
    </div>
  )
}
