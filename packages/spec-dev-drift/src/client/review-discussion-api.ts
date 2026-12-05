import type { DiscussionModelRoute } from './review-discussion-models.ts'

export type { DiscussionModelRoute }

export type DiscussionAction = 'ask' | 'steer' | 'edit' | 'cancel' | 'resume'

export interface DiscussionMessage {
  readonly id: string
  readonly turnId: string
  readonly role: 'user' | 'assistant'
  readonly action: 'ask' | 'edit'
  readonly text: string
  readonly state: 'queued' | 'running' | 'complete' | 'stopped' | 'error'
  readonly error: string | null
  readonly model: DiscussionModelRoute | null
  readonly steering: readonly string[]
}

export interface DiscussionSnapshot {
  readonly ok: true
  readonly running: boolean
  readonly queued: number
  readonly paused: boolean
  readonly activeTurnId: string | null
  readonly messages: readonly DiscussionMessage[]
}

interface DiscussionScope {
  readonly sessionId: string
  readonly annotationId: string
}

export const EMPTY_DISCUSSION: DiscussionSnapshot = {
  ok: true, running: false, queued: 0, paused: false, activeTurnId: null, messages: [],
}

const DISCUSSION_ENDPOINT = 'code-ruler/reviews/question'

async function requestDiscussion(path: string, options: RequestInit): Promise<DiscussionSnapshot> {
  const response = await fetch(path, { ...options, credentials: 'same-origin' })
  const data = await response.json().catch(() => null)
  if (!response.ok || data?.ok !== true) {
    throw new Error(data?.message || `讨论请求失败（HTTP ${response.status}）`)
  }
  return data as DiscussionSnapshot
}

export function fetchDiscussion(scope: DiscussionScope, signal: AbortSignal): Promise<DiscussionSnapshot> {
  return requestDiscussion(`${DISCUSSION_ENDPOINT}?${new URLSearchParams({
    sessionId: scope.sessionId,
    annotationId: scope.annotationId,
  })}`, { signal })
}

export function postDiscussion(
  message: DiscussionScope & {
    readonly action: DiscussionAction
    readonly question?: string
    readonly model?: DiscussionModelRoute | null
    readonly turnId?: string
  },
): Promise<DiscussionSnapshot> {
  return requestDiscussion(DISCUSSION_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(message),
  })
}
