"use client"

import { useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"
import { Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { FormError, FormField } from "@/components/form-field"
import { api } from "@/lib/api"

type Mode = "company" | "person"

const EMPTY = { name: "", domain: "", people: "", company: "" }

export function AddClientDialog() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<Mode>("company")
  const [form, setForm] = useState(EMPTY)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const names = form.people
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)

  function choose(next: Mode) {
    setMode(next)
    setError(null)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      if (mode === "company") {
        const client = await api.createClient({
          name: form.name,
          domain: form.domain,
        })
        setOpen(false)
        setForm(EMPTY)
        router.push(`/clients/${client.id}`)
        return
      }

      const { results } = await api.addPeople({
        names,
        company: form.company.trim() || null,
      })
      const failed = results.filter((row) => !row.ok)
      const added = results.filter((row) => row.ok && row.clientId)
      if (added.length) router.refresh()
      if (failed.length) {
        setError(failed.map((row) => row.message).join(" "))
        const addedNames = new Set(added.map((row) => row.name))
        setForm({
          ...form,
          people: names.filter((name) => !addedNames.has(name)).join("\n"),
        })
        return
      }

      setOpen(false)
      setForm(EMPTY)
      const clientIds = [...new Set(added.map((row) => row.clientId))]
      if (clientIds.length === 1 && clientIds[0])
        router.push(`/clients/${clientIds[0]}`)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const companyReady = Boolean(form.name.trim() && form.domain.trim())

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>
        <Plus />
        Add client
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {mode === "company" ? "Add a company" : "Add a person"}
            </DialogTitle>
            <DialogDescription>
              {mode === "company"
                ? "A company is a client. Open it to see who its people can introduce you to."
                : "A person's current company is added with them. Name a company to add them there instead."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-1">
            <Button
              type="button"
              variant={mode === "company" ? "secondary" : "outline"}
              onClick={() => choose("company")}
            >
              Company
            </Button>
            <Button
              type="button"
              variant={mode === "person" ? "secondary" : "outline"}
              onClick={() => choose("person")}
            >
              Person
            </Button>
          </div>
          {mode === "company" ? (
            <>
              <FormField id="client-name" label="Company name">
                <Input
                  id="client-name"
                  required
                  autoFocus
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Acme Corp"
                />
              </FormField>
              <FormField
                id="client-domain"
                label="Website"
                hint="We use it to find the company's people and look up their accounts."
              >
                <Input
                  id="client-domain"
                  required
                  value={form.domain}
                  onChange={(e) => setForm({ ...form, domain: e.target.value })}
                  placeholder="acme.com"
                />
              </FormField>
            </>
          ) : (
            <>
              <FormField
                id="client-people"
                label="People"
                hint="One full name per line. Their networks start reading once they are added."
              >
                <Textarea
                  id="client-people"
                  required
                  autoFocus
                  value={form.people}
                  onChange={(e) => setForm({ ...form, people: e.target.value })}
                  placeholder={"Eddie Maalouf\nJordan Ross"}
                  rows={4}
                />
              </FormField>
              <FormField
                id="client-person-company"
                label="Company"
                hint="Leave this blank to use each person's current company."
              >
                <Input
                  id="client-person-company"
                  value={form.company}
                  onChange={(e) =>
                    setForm({ ...form, company: e.target.value })
                  }
                  placeholder="Bad Marketing"
                />
              </FormField>
            </>
          )}
          <FormError message={error} />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                saving ||
                (mode === "company" ? !companyReady : names.length === 0)
              }
            >
              {saving
                ? "Adding…"
                : mode === "company"
                  ? "Add company"
                  : names.length > 1
                    ? "Add people"
                    : "Add person"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
