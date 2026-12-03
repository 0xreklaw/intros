/**
 * The facts we hold about a prospect, and two ways to turn them into a short written profile:
 * the LLM (see `writeBrief` in llm.ts), or `factsBrief` below when no key is set or the call
 * fails. Pure, so it is tested without a database or network.
 */

export interface ProspectFacts {
  name: string | null
  title: string | null
  company: string | null
  industry: string | null
  location: string | null
  headline: string | null
  /** Full bio or about text. */
  about: string | null
  experience: {
    title: string | null
    company: string
    period?: string | null
  }[]
  skills: string[]
  /**
   * Pages we opened from a link on this person. The text is what the page said, so it is
   * newer and more specific than a bio that only linked to it.
   */
  sites?: { url: string; title: string | null; text: string }[]
}

const clean = (v: string | null | undefined) => v?.trim() || null

const jobLine = (e: ProspectFacts["experience"][number]) => {
  const role = e.title ? `${e.title} at ${e.company}` : e.company
  return e.period ? `${role} (${e.period})` : role
}

/**
 * A role still going on, or the first one when the dates do not say otherwise.
 * An ended year is earlier: it is a weaker sign of what they need now.
 */
export function experienceStanding(
  period: string | null | undefined,
  index: number
): "Current" | "Earlier" {
  const p = period?.toLowerCase() ?? ""
  if (/present|current|\bnow\b/.test(p)) return "Current"
  const years = [...p.matchAll(/\b(?:19|20)\d{2}\b/g)].map((m) => Number(m[0]))
  const ended = years.length >= 2 ? years[years.length - 1]! : null
  if (ended !== null && ended < new Date().getFullYear()) return "Earlier"
  return index === 0 ? "Current" : "Earlier"
}

/** Every fact as labelled lines. This is what the LLM reads, and what the cache keys on. */
export function factsText(f: ProspectFacts): string {
  const line = (label: string, value: string | null | undefined) => {
    const v = clean(value)
    return v ? [`${label}: ${v}`] : []
  }
  const current = f.experience.filter(
    (e, i) => experienceStanding(e.period, i) === "Current"
  )
  const earlier = f.experience.filter(
    (e, i) => experienceStanding(e.period, i) === "Earlier"
  )
  const lines = [
    ...line("Name", f.name),
    ...line("Location", f.location),
    ...(f.sites ?? []).map((site) => {
      const name = site.title ? `${site.title} (${site.url})` : site.url
      return `What they do now, from their website: ${name}: ${site.text.slice(0, 700)}`
    }),
    ...(current.length ? [`Current: ${current.map(jobLine).join("; ")}`] : []),
    ...line("Title", f.title),
    ...line("Company", f.company),
    ...line("Industry", f.industry),
    ...line("Headline", f.headline),
    ...line("About", f.about),
    ...(earlier.length ? [`Earlier: ${earlier.map(jobLine).join("; ")}`] : []),
    ...(f.skills.length ? [`Skills: ${f.skills.join(", ")}`] : []),
  ]
  return lines.join("\n")
}

/** True when there is more than a name to write about. */
export function hasFacts(f: ProspectFacts): boolean {
  return Boolean(
    clean(f.title) ||
    clean(f.company) ||
    clean(f.about) ||
    clean(f.headline) ||
    f.experience.length ||
    f.skills.length ||
    (f.sites?.length ?? 0) > 0
  )
}

/** A plain paragraph built straight from the facts, with no model involved. */
export function factsBrief(f: ProspectFacts): string {
  const name = clean(f.name) ?? "This person"
  if (!hasFacts(f))
    return `We only know ${name === "This person" ? "a name" : name} so far. Fetch their profile to build this out.`

  const role = [clean(f.title), clean(f.company)].filter(Boolean).join(" at ")
  const sentences: string[] = []

  let intro = role ? `${name} is ${role}` : name
  if (clean(f.industry)) intro += ` in ${f.industry}`
  if (clean(f.location)) intro += `, based in ${f.location}`
  sentences.push(`${intro}.`)

  const headline = clean(f.headline)
  if (headline && headline !== role)
    sentences.push(`${headline.replace(/\.$/, "")}.`)

  const about = clean(f.about)
  if (about) {
    const first = about
      .split(/(?<=[.!?])\s+/)
      .slice(0, 2)
      .join(" ")
    sentences.push(first.length > 300 ? `${first.slice(0, 297)}…` : first)
  }

  const earlier = f.experience.filter(
    (e) => !(e.company === f.company && e.title === f.title)
  )
  if (earlier.length)
    sentences.push(
      `Before that: ${earlier.slice(0, 3).map(jobLine).join("; ")}.`
    )
  if (f.skills.length)
    sentences.push(`Known for ${f.skills.slice(0, 5).join(", ")}.`)

  return sentences.join(" ")
}
