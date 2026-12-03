/** What one rating pass should do next. Kept pure so the stop conditions can be tested. */
export type ScoreAction = "score" | "review" | "done" | "stuck" | "failed"

export function scoreAction(input: {
  error: string | null
  pending: number
  previousPending: number | null
  reviewPending: boolean
  reviewing: boolean
}): ScoreAction {
  if (input.error) return "failed"
  if (input.pending > 0) {
    // A pass that scores nobody would otherwise repeat until the attempt cap.
    if (
      input.previousPending !== null &&
      input.pending >= input.previousPending
    )
      return "stuck"
    return "score"
  }
  if (input.reviewPending && !input.reviewing) return "review"
  return "done"
}
