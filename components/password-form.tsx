"use client"

import { useState, type FormEvent } from "react"

import { FormError, FormField } from "@/components/form-field"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

/** The password for the whole app. Errors stay on the form. */
export function PasswordForm({ next }: { next: string }) {
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError(null)
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setError(data.error ?? "Wrong password.")
        setPending(false)
        return
      }
      window.location.assign(next)
    } catch {
      setError("Something went wrong. Try again.")
      setPending(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-3">
      <FormField id="password" label="Password">
        <Input
          id="password"
          name="password"
          type="password"
          autoFocus
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      </FormField>
      <FormError message={error} />
      <Button type="submit" disabled={pending || password.length === 0}>
        {pending ? "Checking…" : "Continue"}
      </Button>
    </form>
  )
}
