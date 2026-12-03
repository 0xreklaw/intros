import { Network } from "lucide-react"

import { PasswordForm } from "@/components/password-form"
import { safeNext } from "@/src/web/session"

export const dynamic = "force-dynamic"

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const { next } = await searchParams
  return (
    <div className="flex min-h-svh items-center justify-center px-4">
      <div className="grid w-full max-w-xs gap-6">
        <h1 className="flex items-center gap-2 font-heading text-sm font-medium tracking-tight">
          <span className="flex size-6 items-center justify-center rounded-md bg-brand text-brand-foreground">
            <Network className="size-3.5" strokeWidth={2} />
          </span>
          Intros
        </h1>
        <PasswordForm next={safeNext(next)} />
      </div>
    </div>
  )
}
