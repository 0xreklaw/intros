/**
 * Turning fit and warmth into one ranking and a verdict. Pure, so browser code can use it
 * (for example to rescore a person against a single employee's tie).
 */
export type Recommendation = "ask" | "maybe" | "skip"

export const RECOMMENDATION_LABEL: Record<Recommendation, string> = {
  ask: "Ask for intro",
  maybe: "Maybe",
  skip: "Skip",
}

const FIT_SHARE = 0.75
/**
 * "Ask" needs a real path to them. LinkedIn followers (0.35) count: that is most of
 * the network. Mutual follows (0.8) are stronger and still sort higher via warmth.
 */
const ASK_SCORE = 0.7
export const ASK_WARMTH = 0.35
const MAYBE_SCORE = 0.4

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

export function rankScore(fit: number, warmth: number): number {
  return clamp01(FIT_SHARE * fit + (1 - FIT_SHARE) * warmth)
}

/**
 * Verdict from fit (0–1) and warmth (0–1). Ask is based on fit, not the blended
 * rank, so a LinkedIn follower at fit 80 is still Ask when the path is real.
 */
export function recommend(fit: number, warmth: number): Recommendation {
  if (fit >= ASK_SCORE && warmth >= ASK_WARMTH) return "ask"
  const score = rankScore(fit, warmth)
  return score >= MAYBE_SCORE ? "maybe" : "skip"
}
