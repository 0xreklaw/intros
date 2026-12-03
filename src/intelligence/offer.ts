/**
 * The offer is what the workspace sells. A typed search only narrows who to sell it to.
 * Scores are kept against the combined text, so editing the offer rates everyone again
 * and a repeat view reads the saved rows.
 */

export function scoredQuery(offer: string, focus: string | null): string {
  const base = offer.trim()
  const extra = focus?.trim()
  if (!extra) return base
  return `${base}\n\nFocus on: ${extra}`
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
