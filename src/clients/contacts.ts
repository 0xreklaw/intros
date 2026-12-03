import { list, rec, text } from "./parse"
import { profileUrl, type ProfileLink, type SocialPlatform } from "./types"

/** Emails and phone numbers kept on a person after enrichment. */
export interface StoredContacts {
  emails: string[]
  phones: string[]
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function walk(
  value: unknown,
  key: string,
  visit: (key: string, value: string) => void
) {
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (trimmed) visit(key, trimmed)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) walk(item, key, visit)
    return
  }
  const row = rec(value)
  if (!row) return
  for (const [child, next] of Object.entries(row)) walk(next, child, visit)
}

/** Emails in a treg people response. Only fields that say they are an email. */
export function emailsFrom(body: unknown): string[] {
  const found = new Set<string>()
  walk(body, "", (key, value) => {
    if (!/email/i.test(key) || !EMAIL.test(value)) return
    found.add(value.toLowerCase())
  })
  return [...found]
}

/** Phone numbers in a treg people response. Only fields that say they are a phone. */
export function phonesFrom(body: unknown): string[] {
  const found = new Set<string>()
  walk(body, "", (key, value) => {
    if (!/phone|mobile/i.test(key)) return
    const digits = value.replace(/\D/g, "")
    if (digits.length < 7 || digits.length > 15) return
    found.add(value)
  })
  return [...found]
}

const HOST: Record<string, SocialPlatform> = {
  "linkedin.com": "linkedin",
  "www.linkedin.com": "linkedin",
  "x.com": "x",
  "www.x.com": "x",
  "twitter.com": "x",
  "www.twitter.com": "x",
  "instagram.com": "instagram",
  "www.instagram.com": "instagram",
}

/** Profile URLs mentioned on a fetched LinkedIn payload. */
export function socialsFromProfile(body: unknown): ProfileLink[] {
  const found = new Map<string, ProfileLink>()
  walk(body, "", (_key, value) => {
    if (!/^https?:\/\//i.test(value)) return
    let host = ""
    let path = ""
    try {
      const url = new URL(value)
      host = url.hostname.toLowerCase()
      path = url.pathname
    } catch {
      return
    }
    const platform = HOST[host]
    if (!platform) return
    const handle = path.split("/").filter(Boolean).pop()
    if (!handle || handle.length < 2) return
    const url = profileUrl(platform, handle)
    found.set(`${platform}:${handle.toLowerCase()}`, { platform, url })
  })
  return [...found.values()]
}

export function reachReady(
  metadata: Record<string, unknown> | null | undefined
): boolean {
  return Boolean(rec(metadata?.contacts)?.lookedUp)
}

export function storedContacts(
  metadata: Record<string, unknown> | null | undefined
): StoredContacts {
  const contacts = rec(metadata?.contacts)
  const emails = list(contacts?.emails).flatMap((row) => {
    const email = text(row.email) ?? text(row.value)
    return email && EMAIL.test(email) ? [email.toLowerCase()] : []
  })
  const directEmails = Array.isArray(contacts?.emails)
    ? contacts.emails.flatMap((value) => {
        const email = text(value)
        return email && EMAIL.test(email) ? [email.toLowerCase()] : []
      })
    : []
  const phones = Array.isArray(contacts?.phones)
    ? contacts.phones.flatMap((value) => text(value) ?? [])
    : []
  return {
    emails: [...new Set([...directEmails, ...emails])],
    phones: [...new Set(phones)],
  }
}
