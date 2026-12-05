import type { ClientContext, ClientConversationService, ClientSessionsService } from './runtime.ts'

export interface ModelOverrideDto {
  readonly mode: 'inherit' | 'explicit'
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
}

export interface RuntimePreferencesDto {
  readonly autoDispatchEnabled: boolean
  readonly maxParallelDev: number
  readonly allowRoleSubagents: boolean
  readonly auditOn: readonly string[]
  readonly updatedAt?: string
}

export interface CatalogModelDto {
  readonly id: string
  readonly name: string
  readonly efforts: readonly string[]
  readonly defaultEffort?: string
}

export interface CatalogProviderDto {
  readonly id: string
  readonly name: string
  readonly models: readonly CatalogModelDto[]
  readonly error?: string
}

export interface ControlPlaneStateDto {
  readonly version: string
  readonly preferences: RuntimePreferencesDto
  readonly roles: Record<
    'spec' | 'dev' | 'drift',
    {
      readonly primary: ModelOverrideDto
      readonly subagent: ModelOverrideDto
    }
  >
  readonly catalog: {
    readonly providers: readonly CatalogProviderDto[]
  }
}

export interface AnalyticsSummaryDto {
  readonly range: 'all' | '7d' | '24h'
  readonly projectIdFilter: string | null
  readonly generatedAt: string
  readonly totals: {
    readonly calls: number
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cacheReadTokens: number
    readonly cacheWriteTokens: number
    readonly reasoningTokens: number
    readonly totalTokens: number
    readonly cacheHitRate: number
  }
  readonly byRole: ReadonlyArray<{
    readonly role: 'lead' | 'spec' | 'dev' | 'drift'
    readonly calls: number
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cacheReadTokens: number
    readonly cacheWriteTokens: number
    readonly reasoningTokens: number
    readonly totalTokens: number
    readonly primaryTokens: number
    readonly helperTokens: number
    readonly sharePct: number
    readonly topModel: string | null
  }>
  readonly byRoleTier: ReadonlyArray<{
    readonly role: 'lead' | 'spec' | 'dev' | 'drift'
    readonly tier: 'primary' | 'helper'
    readonly calls: number
    readonly totalTokens: number
    readonly sharePct: number
  }>
  readonly byModel: ReadonlyArray<{
    readonly provider: string
    readonly model: string
    readonly calls: number
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cacheReadTokens: number
    readonly reasoningTokens: number
    readonly totalTokens: number
    readonly sharePct: number
  }>
  readonly byProject: ReadonlyArray<{
    readonly projectId: string
    readonly projectRoot: string
    readonly projectName: string
    readonly calls: number
    readonly totalTokens: number
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cacheReadTokens: number
    readonly reasoningTokens: number
    readonly sharePct: number
    readonly lastActiveAt: string
    readonly roles: Record<'lead' | 'spec' | 'dev' | 'drift', number>
  }>
  readonly bySession: ReadonlyArray<{
    readonly rootSessionId: string
    readonly projectId: string
    readonly projectRoot: string
    readonly projectName: string
    readonly calls: number
    readonly totalTokens: number
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cacheReadTokens: number
    readonly reasoningTokens: number
    readonly sharePct: number
    readonly lastActiveAt: string
    readonly roles: Record<'lead' | 'spec' | 'dev' | 'drift', number>
    readonly models: readonly string[]
  }>
}

export interface KnownProjectDto {
  readonly projectId: string
  readonly projectRoot: string
  readonly worktreeRoot: string
  readonly projectName: string
  readonly proposalCount: number
  readonly lastUpdatedAt: string
}

export interface DiffLineDto {
  readonly kind: 'context' | 'del' | 'add'
  readonly oldLine: number | null
  readonly newLine: number | null
  readonly content: string
  readonly hasNewline: boolean
}

export interface DiffHunkDto {
  readonly oldStart: number
  readonly oldCount: number
  readonly newStart: number
  readonly newCount: number
  readonly lines: readonly DiffLineDto[]
}

export interface ReviewFileDto {
  readonly path: string
  readonly op: 'add' | 'modify' | 'delete'
  readonly beforeExists: boolean
  readonly afterExists: boolean
  readonly beforeSha: string | null
  readonly afterSha: string | null
  readonly beforeText?: string | null
  readonly afterText?: string | null
  readonly diffPatch: string
  readonly hunks: readonly DiffHunkDto[]
}

export interface ReviewViewDto {
  readonly proposalId: string
  readonly revisionId: string
  readonly title: string
  readonly revision: number
  readonly state: string
  readonly rationale: string
  readonly evidenceVersion: string
  readonly reviewDigest: string
  readonly shortCode: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly files: readonly ReviewFileDto[]
  readonly decision: {
    readonly decisionId: string
    readonly decision: string
    readonly comment: string
    readonly decidedAt: string
    readonly source: Record<string, unknown>
  } | null
  readonly applyOperation: {
    readonly applyOpId: string
    readonly status: string
    readonly errorMessage: string | null
  } | null
}

export interface ReviewAnnotationDto {
  readonly annotationId: string
  readonly proposalId: string
  readonly revision: number
  readonly filePath: string
  readonly hunkIndex: number | null
  readonly lineSide: 'old' | 'new' | 'context' | null
  readonly lineNumber: number | null
  readonly endLineNumber?: number | null
  readonly startOffset?: number | null
  readonly endOffset?: number | null
  readonly focusLineNumber?: number | null
  readonly focusEndLineNumber?: number | null
  readonly quote: string | null
  readonly comment: string
  readonly kind?: 'mark' | 'note' | 'question'
  readonly status: 'open' | 'submitted' | 'resolved' | 'queued' | 'processing'
  readonly colorIndex?: number
  readonly error?: string | null
  readonly unmatched?: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

export interface ReviewReplacementDto {
  readonly annotationId: string
  readonly filePath: string
  readonly startOffset: number
  readonly endOffset: number
  readonly text: string
  readonly previousRevision: number
}

export interface WorkspaceProposalSummaryDto {
  readonly proposalId: string
  readonly title: string
  readonly currentRevision: number
  readonly state: string
  readonly shortCode: string
  readonly reviewDigest: string
  readonly fileCount: number
  readonly hunkCount: number
  readonly openAnnotationCount: number
  readonly createdAt: string
  readonly updatedAt: string
}

export interface ReviewsResponseDto {
  readonly changeToken?: string
  readonly projectRoot: string | null
  readonly knownProjects: readonly KnownProjectDto[]
  readonly proposals: readonly WorkspaceProposalSummaryDto[]
  readonly activeReview: ReviewViewDto | null
  readonly annotations: readonly ReviewAnnotationDto[]
  readonly lastAnnotationEdit?: ReviewReplacementDto | null
}

interface ReviewsUnchangedDto {
  readonly changeToken: string
  readonly unchanged: true
}

export type ArchiveCategoryDto = 'software_spec' | 'dev_spec' | 'precedent_doc' | 'governance_doc'

export interface ArchiveOutlineDto {
  readonly heading: string
  readonly level: number
  readonly line: number
  readonly clauseId: string | null
}

export interface ArchiveHistoryItemDto {
  readonly proposalId: string
  readonly revision: number
  readonly title: string
  readonly state: string
  readonly shortCode: string
  readonly rationale: string
  readonly evidenceVersion: string
  readonly op: string
  readonly decision: string | null
  readonly decidedAt: string | null
  readonly decisionSource: Record<string, unknown> | null
  readonly applyStatus: string | null
  readonly createdAt: string
}

export interface ArchivePrecedentDto {
  readonly precedentId: string
  readonly projectId: string
  readonly caseIds: readonly string[]
  readonly rulingText: string
  readonly decisionSource: Record<string, unknown>
  readonly targetObject: string
  readonly allowedOperation: string
  readonly validFrom: string
  readonly validUntil: string
  readonly maxUses: number
  readonly usedCount: number
  readonly revoked: boolean
  readonly revisionId: string | null
  readonly reviewDigest: string | null
}

export interface ArchiveCaseDto {
  readonly caseId: string
  readonly intent: string
  readonly diffRef: string
  readonly anchors: Record<string, unknown>
  readonly scope: Record<string, unknown>
  readonly status: 'OBSERVING' | 'EXEMPT' | 'GRADUATED'
  readonly graduatedProposalId: string | null
  readonly graduatedClauseRef: string | null
  readonly timeline: ReadonlyArray<{
    readonly eventType: string
    readonly detail: Record<string, unknown>
    readonly createdAt: string
  }>
}

export interface ArchiveDocSummaryDto {
  readonly path: string
  readonly category: ArchiveCategoryDto
  readonly title: string
  readonly description: string
  readonly exists: boolean
  readonly protected: boolean
  readonly inSpecFiles: boolean
  readonly trackedByProposals: boolean
  readonly sha256: string | null
  readonly lineCount: number
  readonly byteSize: number
  readonly pendingProposalId: string | null
  readonly revisionCount: number
  readonly linkedCaseCount: number
  readonly linkedPrecedentCount: number
  readonly updatedAt: string | null
}

export interface ArchiveDocDetailDto extends ArchiveDocSummaryDto {
  readonly content: string | null
  readonly outline: readonly ArchiveOutlineDto[]
  readonly history: readonly ArchiveHistoryItemDto[]
  readonly linkedCases: readonly ArchiveCaseDto[]
  readonly linkedPrecedents: readonly ArchivePrecedentDto[]
}

export interface ArchivesResponseDto {
  readonly projectRoot: string | null
  readonly knownProjects: readonly KnownProjectDto[]
  readonly configured: boolean
  readonly configPath: string | null
  readonly documents: readonly ArchiveDocSummaryDto[]
  readonly precedents: readonly ArchivePrecedentDto[]
  readonly cases: readonly ArchiveCaseDto[]
  readonly activeDocument: ArchiveDocDetailDto | null
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  })
  const text = await res.text()
  const parsed = text ? (JSON.parse(text) as any) : {}
  if (!res.ok) {
    const msg = parsed?.message || parsed?.error || `HTTP ${res.status}`
    throw new Error(msg)
  }
  return parsed as T
}

export function fetchControlPlaneState(projectRoot?: string): Promise<ControlPlaneStateDto> {
  const qs = projectRoot ? `?projectRoot=${encodeURIComponent(projectRoot)}` : ''
  return apiFetch<ControlPlaneStateDto>(`code-ruler/state${qs}`)
}

export function postControlPlaneState(payload: Record<string, unknown>): Promise<ControlPlaneStateDto> {
  return apiFetch<ControlPlaneStateDto>('code-ruler/state', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function fetchUsageAnalytics(range: 'all' | '7d' | '24h', projectId?: string): Promise<AnalyticsSummaryDto> {
  const params = new URLSearchParams({ range })
  if (projectId) params.set('projectId', projectId)
  return apiFetch<AnalyticsSummaryDto>(`code-ruler/analytics?${params.toString()}`)
}

export function clearUsageAnalytics(): Promise<{ ok: boolean; deletedCount: number }> {
  return apiFetch('code-ruler/analytics/clear', { method: 'POST', body: '{}' })
}

export function fetchPendingReviews(sessionId: string, signal: AbortSignal): Promise<{ readonly count: number }> {
  const params = new URLSearchParams({ sessionId })
  return apiFetch(`code-ruler/reviews/pending?${params.toString()}`, { signal })
}

export function fetchReviews(args: {
  sessionId?: string
  projectRoot?: string
  proposalId?: string
  revision?: number
  since?: string
  signal?: AbortSignal
}): Promise<ReviewsResponseDto | ReviewsUnchangedDto> {
  const params = new URLSearchParams()
  if (args.sessionId) params.set('sessionId', args.sessionId)
  if (args.projectRoot) params.set('projectRoot', args.projectRoot)
  if (args.proposalId) params.set('proposalId', args.proposalId)
  if (args.revision !== undefined) params.set('revision', String(args.revision))
  if (args.since) params.set('since', args.since)
  const qs = params.toString()
  return apiFetch(`code-ruler/reviews${qs ? `?${qs}` : ''}`, { signal: args.signal })
}

export function postReviewAnnotate<T>(payload: Record<string, unknown>): Promise<T> {
  return apiFetch<T>('code-ruler/reviews/annotate', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function postReviewAction(payload: Record<string, unknown>): Promise<any> {
  return apiFetch('code-ruler/reviews/action', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function fetchArchives(args: {
  sessionId?: string
  projectRoot?: string
  path?: string
}): Promise<ArchivesResponseDto> {
  const params = new URLSearchParams()
  if (args.sessionId) params.set('sessionId', args.sessionId)
  if (args.projectRoot) params.set('projectRoot', args.projectRoot)
  if (args.path) params.set('path', args.path)
  const qs = params.toString()
  return apiFetch<ArchivesResponseDto>(`code-ruler/archives${qs ? `?${qs}` : ''}`)
}

export function postArchiveSave(payload: Record<string, unknown>): Promise<any> {
  return apiFetch('code-ruler/archives/save', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function postArchivePrecedent(payload: Record<string, unknown>): Promise<any> {
  return apiFetch('code-ruler/archives/precedent', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

// Shared reactive Control Plane store so composer pill & sidebar & settings stay synchronized.
let sharedState: ControlPlaneStateDto | null = null
let sharedLoading = false
let sharedError: string | null = null
const listeners = new Set<() => void>()

function emitState(): void {
  for (const fn of listeners) {
    try {
      fn()
    } catch {
      // Ignore subscriber render error.
    }
  }
}

export async function refreshSharedState(projectRoot?: string): Promise<ControlPlaneStateDto | null> {
  sharedLoading = true
  emitState()
  try {
    sharedState = await fetchControlPlaneState(projectRoot)
    sharedError = null
  } catch (err) {
    sharedError = err instanceof Error ? err.message : String(err)
  } finally {
    sharedLoading = false
    emitState()
  }
  return sharedState
}

export async function mutateSharedState(payload: Record<string, unknown>): Promise<ControlPlaneStateDto> {
  const next = await postControlPlaneState(payload)
  sharedState = next
  sharedError = null
  emitState()
  return next
}

export function subscribeSharedState(listener: () => void): () => void {
  listeners.add(listener)
  if (!sharedState && !sharedLoading) {
    void refreshSharedState()
  }
  return () => {
    listeners.delete(listener)
  }
}

export function getSharedStateSnapshot(): {
  readonly state: ControlPlaneStateDto | null
  readonly loading: boolean
  readonly error: string | null
} {
  return { state: sharedState, loading: sharedLoading, error: sharedError }
}

export function resolveClientSessionCwd(ctx: ClientContext, sessionId?: string): string | undefined {
  if (!sessionId) return undefined
  try {
    const sessions = ctx.sessions ?? ctx.get?.<ClientSessionsService>('sessions')
    const cwd = sessions?.binding?.(sessionId)?.session?.header?.cwd ?? sessions?.list?.getSnapshot().byId[sessionId]?.cwd
    return typeof cwd === 'string' && cwd.trim().length > 0 ? cwd.trim() : undefined
  } catch {
    return undefined
  }
}

export function resolveClientSelectedSessionId(ctx: ClientContext): string | undefined {
  try {
    const workspace = ctx.get?.<{
      readonly selection?: { getSnapshot(): { readonly sessionId?: string } }
    }>('uiWorkspace')
    return workspace?.selection?.getSnapshot().sessionId
  } catch {
    return undefined
  }
}

export async function sendPromptToSession(
  ctx: ClientContext,
  sessionId: string | undefined,
  text: string,
): Promise<boolean> {
  if (!sessionId || !ctx.sessions?.scope) return false
  try {
    const scope = ctx.sessions.scope(sessionId)
    const conv = scope?.get?.<ClientConversationService>('conversation')
    if (conv && typeof conv.send === 'function') {
      await conv.send(text)
      return true
    }
  } catch {
    return false
  }
  return false
}
