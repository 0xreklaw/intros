/**
 * The offer is what the workspace sells. A typed search only narrows who to sell it to.
 * Scores are kept against the combined text, so editing the offer rates everyone again
 * and a repeat view reads the saved rows.
 */

export function scoredQuery(
  offer: string,
  signals: string | null,
  focus: string | null
): string {
  const parts = [offer.trim()]
  const watch = signals?.trim()
  if (watch) parts.push(`Signals to watch for:\n${watch}`)
  const extra = focus?.trim()
  if (extra) parts.push(`Focus on: ${extra}`)
  return parts.filter(Boolean).join("\n\n")
}

/** Short words for the screen and for agents. Never the whole offer. */
export function searchLabel(
  focus: string | null,
  summary: string | null
): string {
  const typed = focus?.trim()
  if (typed) return typed
  return summary?.trim() || "People who would buy what you sell"
}
