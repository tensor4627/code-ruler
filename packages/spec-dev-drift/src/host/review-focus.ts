// Only the active proposal identifier is needed to interpret numbered marks in chat.
const proposalsBySession = new Map<string, string>()
const MAX_SESSIONS = 256

export function recordReviewFocus(sessionId: string, proposalId: string): void {
  proposalsBySession.delete(sessionId)
  proposalsBySession.set(sessionId, proposalId)
  if (proposalsBySession.size > MAX_SESSIONS) {
    const oldest = proposalsBySession.keys().next()
    if (!oldest.done) proposalsBySession.delete(oldest.value)
  }
}

export function getReviewFocus(sessionId: string | undefined): string | undefined {
  return sessionId ? proposalsBySession.get(sessionId) : undefined
}
