/** Matching names and companies from a person lookup. Pure, so it can be tested without treg. */

export interface PersonHit {
  name: string
  title: string | null
  company: string | null
  linkedin: string | null
}

/** Lower case, accents and punctuation removed, spaces collapsed. */
export function nameKey(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/** Company names compared without legal suffixes, so "BAD Marketing" and "Bad Marketing Inc" match. */
export function companyKey(name: string): string {
  return nameKey(name)
    .replace(
      /\b(incorporated|inc|llc|ltd|limited|corp|corporation|company|co|the)\b/g,
      " "
    )
    .replace(/\s+/g, " ")
    .trim()
}

export function sameCompany(a: string, b: string): boolean {
  const left = companyKey(a)
  const right = companyKey(b)
  return Boolean(left) && left === right
}

function exactName(query: string, candidate: string): boolean {
  const left = nameKey(query)
  const right = nameKey(candidate)
  return Boolean(left) && left === right
}

/** The query's words, in order, with only single-letter extras such as a middle initial. */
function closeName(query: string, candidate: string): boolean {
  const wanted = nameKey(query).split(" ").filter(Boolean)
  const got = nameKey(candidate).split(" ").filter(Boolean)
  if (wanted.length < 2) return false
  let i = 0
  const extra: string[] = []
  for (const word of got) {
    if (word === wanted[i]) i += 1
    else extra.push(word)
  }
  return i === wanted.length && extra.every((word) => word.length === 1)
}

/**
 * The search row for this person. An exact name wins over a middle initial.
 * A company hint, then a company we already have, breaks a tie. The first row
 * wins when nothing else does, because the directory ranks the current role first.
 */
export function pickPersonHit(
  query: string,
  rows: PersonHit[],
  opts?: { company?: string | null; knownCompanies?: string[] }
): PersonHit | null {
  const named = rows.filter(
    (row) =>
      row.name && (exactName(query, row.name) || closeName(query, row.name))
  )
  if (!named.length) return null
  const exact = named.filter((row) => exactName(query, row.name))
  let pool = exact.length ? exact : named

  const hint = opts?.company?.trim()
  if (hint) {
    const hinted = pool.filter(
      (row) => row.company && sameCompany(row.company, hint)
    )
    if (hinted.length) pool = hinted
  }

  const known = (opts?.knownCompanies ?? []).filter((name) => name.trim())
  if (known.length) {
    const matched = pool.filter(
      (row) =>
        row.company && known.some((name) => sameCompany(row.company!, name))
    )
    if (matched.length) pool = matched
  }

  return pool[0] ?? null
}
