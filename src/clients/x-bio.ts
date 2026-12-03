import { list, rec, text } from "./parse"

const BIO_MAX = 160

/**
 * The X bio plus any website it points at. A follower list often leaves the site as a
 * shortened link inside the bio and a separate expanded address on the account.
 */
export function xProfileBio(user: Record<string, unknown>): string | null {
  const description = text(user.description)?.slice(0, BIO_MAX) ?? ""
  const links = new Set<string>()
  const entities = rec(user.entities)
  for (const group of [rec(entities?.description), rec(entities?.url)]) {
    for (const item of list(group?.urls)) {
      const expanded = text(item.expanded_url) ?? text(item.url)
      if (expanded) links.add(expanded)
    }
  }
  const bio = [description, ...links].filter(Boolean).join(" ").trim()
  return bio ? bio.slice(0, 600) : null
}
