import { UsageAnalyticsService, type UsageRange } from '../analytics/usage.ts'
import { ArchiveService, type ArchiveCategory } from '../archives/service.ts'
import { RoleSettingsService, type RoleModelTier, type SettingsScope } from '../config/role-settings.ts'
import { ReviewAnnotationQueue } from '../proposals/annotation-processing.ts'
import { getReviewAnnotationEdit } from '../proposals/annotation-revisions.ts'
import {
  HunkReviewService,
  type AnnotationLineSide,
  type SelectedHunkRef,
} from '../proposals/hunk-review.ts'
import { ProposalService, type ProjectBinding } from '../proposals/service.ts'
import type { PartialModelOverride, SddRole } from '../roles/model-policy.ts'
import type { StateDatabase } from '../storage/db.ts'
import {
  resolveHostService,
  type DshHttpIncomingRequest,
  type DshHttpServerResponse,
  type DshLlmRuntime,
  type DshPluginContext,
} from './dsh-types.ts'
import { recordReviewFocus } from './review-focus.ts'
import { readReviewDiscussionContext, registerReviewQuestionApi } from './review-questions.ts'
import { streamReviewSpec } from './review-spec-model.ts'

export const CODE_RULER_STATE_PATH = '/code-ruler/state'
export const CODE_RULER_ANALYTICS_PATH = '/code-ruler/analytics'
export const CODE_RULER_ANALYTICS_CLEAR_PATH = '/code-ruler/analytics/clear'
export const CODE_RULER_REVIEWS_PATH = '/code-ruler/reviews'
export const CODE_RULER_PENDING_REVIEWS_PATH = '/code-ruler/reviews/pending'
export const CODE_RULER_REVIEWS_ANNOTATE_PATH = '/code-ruler/reviews/annotate'
export const CODE_RULER_REVIEWS_ACTION_PATH = '/code-ruler/reviews/action'
export const CODE_RULER_ARCHIVES_PATH = '/code-ruler/archives'
export const CODE_RULER_ARCHIVES_SAVE_PATH = '/code-ruler/archives/save'
export const CODE_RULER_ARCHIVES_PRECEDENT_PATH = '/code-ruler/archives/precedent'

const MAX_BODY_BYTES = 64 * 1024
const MAX_CONTENT_BODY_BYTES = 1024 * 1024
const VALID_ROLES = new Set<SddRole>(['spec', 'dev', 'drift'])
const UNBOUND_REVIEW_CHANGE_TOKEN = 'unbound'
const SPEC_ANNOTATION_SYSTEM = [
  '你是 CodeRuler 的 Spec 角色，正在对待审阅提案进行限定区域的修订。',
  '根据 instruction 修改 editableText。reference 只定位稿件；selectedOriginal 存在时是审阅人选中的原文。',
  'discussionContext 只补充理解 instruction 所需的上下文。只执行当前修改要求。',
  '保持所选区域内与修改要求无关的文字和 Markdown 结构。替换文本只对应 editableText 的当前选区。',
  '如果 editableText 为空且包含 insertion，则在该位置插入文字。需要独占一行时，依据 insertion 保留必要的换行。',
  '返回 JSON 对象 {"replacement":"替换后的完整选中文字"}。需要删除时使用空字符串。',
  '不要输出围栏、解释、全文、补丁或额外字段。',
].join('\n')

export interface CatalogModelEntry {
  readonly id: string
  readonly name: string
  readonly efforts: readonly string[]
  readonly defaultEffort?: string
}

export interface CatalogProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly CatalogModelEntry[]
  readonly error?: string
}

function sendJson(res: DshHttpServerResponse, status: number, payload: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

function sendMethodNotAllowed(res: DshHttpServerResponse, allow: 'GET' | 'POST'): void {
  res.statusCode = 405
  res.setHeader('allow', allow)
  res.setHeader('cache-control', 'no-store')
  res.end()
}

async function readJsonBody(
  req: DshHttpIncomingRequest & AsyncIterable<Buffer>,
  maxBytes = MAX_BODY_BYTES,
): Promise<
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly message: string }
> {
  const ctHeader = req.headers['content-type']
  const ctRaw = Array.isArray(ctHeader) ? ctHeader[0] : ctHeader
  const essence = String(ctRaw ?? '').split(';', 1)[0]?.trim().toLowerCase()
  if (essence !== 'application/json') {
    return {
      ok: false,
      status: 415,
      code: 'unsupported-media-type',
      message: 'content-type must be application/json',
    }
  }

  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.byteLength
    if (total > maxBytes) {
      return {
        ok: false,
        status: 413,
        code: 'payload-too-large',
        message: `request body exceeds ${Math.round(maxBytes / 1024)} KiB limit`,
      }
    }
    chunks.push(chunk)
  }

  const text = Buffer.concat(chunks, total).toString('utf8').trim()
  if (!text) {
    return { ok: true, data: {} }
  }
  try {
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {
        ok: false,
        status: 400,
        code: 'bad-request',
        message: 'JSON body must be an object',
      }
    }
    return { ok: true, data: parsed as Record<string, unknown> }
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'bad-request',
      message: 'Malformed JSON body',
    }
  }
}

async function loadCatalogGroups(llm: DshLlmRuntime | undefined): Promise<CatalogProviderGroup[]> {
  if (!llm) return []
  let providers: ReadonlyArray<{ readonly id: string; readonly name: string }> = []
  try {
    providers = llm.listProviders()
  } catch {
    return []
  }

  const resolveModelInfo = llm.resolveModelInfo ?? llm.resolveModel
  return Promise.all(
    providers.map(async (provider): Promise<CatalogProviderGroup> => {
      try {
        const rawModels = await llm.listModels(provider.id)
        const models = await Promise.all(
          rawModels.map(async (m): Promise<CatalogModelEntry> => {
            if (resolveModelInfo) {
              try {
                const resolved = await resolveModelInfo.call(llm, provider.id, m.id)
                const efforts = resolved.reasoning?.efforts?.map((e) => e.id) ?? []
                return {
                  id: m.id,
                  name: resolved.name || m.name || m.id,
                  efforts,
                  ...(resolved.reasoning?.defaultEffort ? { defaultEffort: resolved.reasoning.defaultEffort } : {}),
                }
              } catch {
                // Fall back to basic model listing when metadata resolution fails.
              }
            }
            return {
              id: m.id,
              name: m.name || m.id,
              efforts: [],
            }
          }),
        )
        return { id: provider.id, name: provider.name || provider.id, models }
      } catch (error) {
        return {
          id: provider.id,
          name: provider.name || provider.id,
          models: [],
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }),
  )
}

function validateModelOverride(
  raw: unknown,
  label: string,
): { readonly ok: true; readonly value: PartialModelOverride } | { readonly ok: false; readonly message: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, message: `${label} must be an object.` }
  }
  const obj = raw as Record<string, unknown>
  if (obj.mode === 'inherit') {
    return { ok: true, value: { mode: 'inherit' } }
  }
  const provider = typeof obj.provider === 'string' ? obj.provider.trim() : ''
  const model = typeof obj.model === 'string' ? obj.model.trim() : ''
  const reasoningEffort =
    typeof obj.reasoningEffort === 'string' && obj.reasoningEffort.trim().length > 0
      ? obj.reasoningEffort.trim()
      : undefined
  if (!provider || !model) {
    return { ok: false, message: `${label} explicit override requires non-empty provider and model.` }
  }
  return {
    ok: true,
    value: {
      mode: 'explicit',
      provider,
      model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    },
  }
}

export function registerCodeRulerHttpApi(
  ctx: DshPluginContext,
  getStorage: () => StateDatabase,
): () => void {
  const mountRoutes = (carrierCtx: DshPluginContext): (() => void) => {
    const webServer = resolveHostService(carrierCtx, 'webServer')
    const connection = resolveHostService(carrierCtx, 'connection')
    if (!webServer) return () => {}

    const rejectIfUnauthorized = (req: DshHttpIncomingRequest, res: DshHttpServerResponse): boolean => {
      if (!connection) return false
      const status = connection.requestRejection(req)
      if (status === undefined) return false
      res.statusCode = status
      res.setHeader('cache-control', 'no-store')
      res.end()
      return true
    }

    const buildStatePayload = async (projectRoot?: string) => {
      const settings = new RoleSettingsService(getStorage())
      const snapshot = settings.getControlPlaneSnapshot(projectRoot)
      const providers = await loadCatalogGroups(resolveHostService(ctx, 'llm'))
      return {
        version: '0.2.12',
        preferences: snapshot.preferences,
        roles: snapshot.roles,
        catalog: { providers },
      }
    }

    const d1 = webServer.register({
      kind: 'exact',
      path: CODE_RULER_STATE_PATH,
      handler: async (req, res) => {
        if (rejectIfUnauthorized(req, res)) return
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const queryProjectRoot = url.searchParams.get('projectRoot')?.trim() || undefined

        if (req.method === 'GET') {
          sendJson(res, 200, await buildStatePayload(queryProjectRoot))
          return
        }

        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'GET')
          return
        }

        const bodyRes = await readJsonBody(req)
        if (!bodyRes.ok) {
          sendJson(res, bodyRes.status, { code: bodyRes.code, message: bodyRes.message })
          return
        }

        const body = bodyRes.data
        const settings = new RoleSettingsService(getStorage())
        const scope: SettingsScope = body.scope === 'project' ? 'project' : 'profile'
        const projectRoot =
          typeof body.projectRoot === 'string' && body.projectRoot.trim()
            ? body.projectRoot.trim()
            : queryProjectRoot

        if (scope === 'project' && !projectRoot) {
          sendJson(res, 400, { code: 'bad-request', message: 'scope=project requires non-empty projectRoot.' })
          return
        }

        if (body.reset === true) {
          settings.resetAllPreferences()
          sendJson(res, 200, await buildStatePayload(projectRoot))
          return
        }

        if (body.preferences !== undefined) {
          if (typeof body.preferences !== 'object' || body.preferences === null || Array.isArray(body.preferences)) {
            sendJson(res, 400, { code: 'bad-request', message: 'preferences must be an object.' })
            return
          }
          const rawPrefs = body.preferences as Record<string, unknown>
          if (rawPrefs.maxParallelDev !== undefined) {
            const n = Number(rawPrefs.maxParallelDev)
            if (!Number.isInteger(n) || n < 1 || n > 4) {
              sendJson(res, 400, { code: 'bad-request', message: 'maxParallelDev must be an integer between 1 and 4.' })
              return
            }
          }
          settings.updateRuntimePreferences({
            ...(typeof rawPrefs.autoDispatchEnabled === 'boolean'
              ? { autoDispatchEnabled: rawPrefs.autoDispatchEnabled }
              : {}),
            ...(rawPrefs.maxParallelDev !== undefined
              ? { maxParallelDev: Number(rawPrefs.maxParallelDev) }
              : {}),
            ...(typeof rawPrefs.allowRoleSubagents === 'boolean'
              ? { allowRoleSubagents: rawPrefs.allowRoleSubagents }
              : {}),
            ...(Array.isArray(rawPrefs.auditOn)
              ? { auditOn: rawPrefs.auditOn.filter((x): x is string => typeof x === 'string') }
              : {}),
          })
        }

        if (body.roles !== undefined) {
          if (typeof body.roles !== 'object' || body.roles === null || Array.isArray(body.roles)) {
            sendJson(res, 400, { code: 'bad-request', message: 'roles must be an object.' })
            return
          }
          const rolesObj = body.roles as Record<string, unknown>
          for (const [roleKey, roleVal] of Object.entries(rolesObj)) {
            if (!VALID_ROLES.has(roleKey as SddRole)) {
              sendJson(res, 400, { code: 'bad-request', message: `Unsupported role "${roleKey}".` })
              return
            }
            if (typeof roleVal !== 'object' || roleVal === null || Array.isArray(roleVal)) {
              sendJson(res, 400, { code: 'bad-request', message: `roles.${roleKey} must be an object.` })
              return
            }
            const roleCfg = roleVal as Record<string, unknown>
            const tiers: ReadonlyArray<RoleModelTier> = ['primary', 'subagent']
            for (const tier of tiers) {
              if (roleCfg[tier] === undefined) continue
              const validated = validateModelOverride(roleCfg[tier], `roles.${roleKey}.${tier}`)
              if (!validated.ok) {
                sendJson(res, 400, { code: 'bad-request', message: validated.message })
                return
              }
              const role = roleKey as SddRole
              if (scope === 'project' && projectRoot) {
                if (tier === 'subagent') settings.setProjectSubagentOverride(projectRoot, role, validated.value)
                else settings.setProjectOverride(projectRoot, role, validated.value)
              } else {
                if (tier === 'subagent') settings.setProfileSubagentOverride(role, validated.value)
                else settings.setProfileOverride(role, validated.value)
              }
            }
          }
        }

        sendJson(res, 200, await buildStatePayload(projectRoot))
      },
    })

    const d2 = webServer.register({
      kind: 'exact',
      path: CODE_RULER_ANALYTICS_PATH,
      handler: (req, res) => {
        if (rejectIfUnauthorized(req, res)) return
        if (req.method !== 'GET') {
          sendMethodNotAllowed(res, 'GET')
          return
        }
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const rawRange = url.searchParams.get('range')
        const range: UsageRange = rawRange === '24h' || rawRange === '7d' ? rawRange : 'all'
        const projectId = url.searchParams.get('projectId')
        const summary = new UsageAnalyticsService(getStorage()).querySummary({
          range,
          projectId,
        })
        sendJson(res, 200, summary)
      },
    })

    const resolveBindingForRequest = (args: {
      readonly sessionId?: string | null
      readonly projectRoot?: string | null
    }): ProjectBinding | null => {
      const explicit = args.projectRoot?.trim()
      if (explicit) {
        return { projectRoot: explicit, worktreeRoot: explicit }
      }

      const sid = args.sessionId?.trim()
      if (sid) {
        const agents = resolveHostService(ctx, 'agents')
        const wd = resolveHostService(ctx, 'workingDirectory')
        const agent = agents?.get(sid)
        const liveCwd = (agent?.session && wd?.get(agent.session)) || agent?.session?.header?.cwd
        if (liveCwd && liveCwd.trim()) {
          const root = liveCwd.trim()
          return { projectRoot: root, worktreeRoot: root }
        }

        const db = getStorage()
        const lineage = new UsageAnalyticsService(db).getLineage(sid)
        if (lineage?.projectRoot) {
          return { projectRoot: lineage.projectRoot, worktreeRoot: lineage.projectRoot }
        }

        const usageRow = db
          .stmt(
            `SELECT project_root FROM token_usage_events
             WHERE session_id = ? OR root_session_id = ?
             ORDER BY created_at DESC LIMIT 1`,
          )
          .get(sid, sid) as { project_root: string } | undefined
        if (usageRow?.project_root) {
          return { projectRoot: usageRow.project_root, worktreeRoot: usageRow.project_root }
        }
      }

      return null
    }

    const annotationQueue = new ReviewAnnotationQueue(getStorage, async (binding, sessionId, prompt, signal, model) => {
      let output = ''
      for await (const piece of streamReviewSpec(ctx, getStorage(), binding, sessionId, {
        system: SPEC_ANNOTATION_SYSTEM,
        messages: [{ role: 'user', text: prompt }],
        signal,
        route: model,
        maxTokens: 12_000,
      })) {
        output += piece
        if (output.length > 96_000) throw new Error('Spec 输出超出当前选区的处理上限，请缩小选区后重试。')
      }
      return output
    })
    const disposeReviewQuestion = registerReviewQuestionApi({
      webServer,
      ctx,
      getStorage,
      resolveBindingForRequest,
      rejectIfUnauthorized,
      readJsonBody,
      sendJson,
      sendMethodNotAllowed,
      onEditRequested: ({ binding, sessionId, annotationId, instruction, model }) => {
        const db = getStorage()
        const note = new HunkReviewService(db).getAnnotation(binding, annotationId)
        if (!note || note.status !== 'open') throw new Error('这条批注已处理或正在修改。')
        const review = new ProposalService(db).getReview({ ...binding, proposalId: note.proposalId })
        if (!review || review.revision !== note.revision) throw new Error('提案已有新修订，请从最新选区发起修改。')
        const result = annotationQueue.enqueue(binding, {
          sessionId,
          annotationId,
          proposalId: review.proposalId,
          revision: review.revision,
          digest: review.reviewDigest,
          discussion: { instruction, model, messages: readReviewDiscussionContext(db, annotationId) },
        })
        if (!result.ok) throw new Error(result.message)
      },
    })

    const d3 = webServer.register({
      kind: 'exact',
      path: CODE_RULER_ANALYTICS_CLEAR_PATH,
      handler: (req, res) => {
        if (rejectIfUnauthorized(req, res)) return
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST')
          return
        }
        const result = new UsageAnalyticsService(getStorage()).clearUsage()
        sendJson(res, 200, { ok: true, ...result })
      },
    })

    const disposePendingReviews = webServer.register({
      kind: 'exact',
      path: CODE_RULER_PENDING_REVIEWS_PATH,
      handler: (req, res) => {
        if (rejectIfUnauthorized(req, res)) return
        if (req.method !== 'GET') {
          sendMethodNotAllowed(res, 'GET')
          return
        }
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const sessionId = url.searchParams.get('sessionId')?.trim()
        const count = sessionId ? new ProposalService(getStorage()).countPendingReviewsForSession(sessionId) : 0
        sendJson(res, 200, { count })
      },
    })

    const d4 = webServer.register({
      kind: 'exact',
      path: CODE_RULER_REVIEWS_PATH,
      handler: (req, res) => {
        if (rejectIfUnauthorized(req, res)) return
        if (req.method !== 'GET') {
          sendMethodNotAllowed(res, 'GET')
          return
        }
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const sessionId = url.searchParams.get('sessionId')
        const projectRoot = url.searchParams.get('projectRoot')
        const proposalIdParam = url.searchParams.get('proposalId')?.trim() || undefined
        const revisionRaw = url.searchParams.get('revision')
        const revisionParam = revisionRaw ? Number.parseInt(revisionRaw, 10) : undefined
        const revision = revisionParam !== undefined && Number.isInteger(revisionParam) ? revisionParam : undefined
        const since = url.searchParams.get('since')

        const db = getStorage()
        annotationQueue.recoverInterrupted()
        const binding = resolveBindingForRequest({ sessionId, projectRoot })
        const proposalSvc = new ProposalService(db)
        const changeToken = binding
          ? proposalSvc.getReviewChangeToken({ ...binding, proposalId: proposalIdParam, revision })
          : UNBOUND_REVIEW_CHANGE_TOKEN
        if (since === changeToken) {
          sendJson(res, 200, { changeToken, unchanged: true })
          return
        }

        const knownProjects = new ArchiveService(db).listKnownProjects()
        if (!binding) {
          sendJson(res, 200, {
            changeToken,
            projectRoot: null,
            knownProjects,
            proposals: [],
            activeReview: null,
            annotations: [],
            lastAnnotationEdit: null,
          })
          return
        }

        const reviewSvc = new HunkReviewService(db)
        const proposals = reviewSvc.listWorkspaceProposals(binding)
        const chosenId =
          proposalIdParam ??
          proposals.find((p) => p.state === 'pending_review')?.proposalId ??
          proposals.find((p) => p.state === 'draft')?.proposalId ??
          proposals[0]?.proposalId

        const activeReview = chosenId
          ? proposalSvc.getReview({
              ...binding,
              proposalId: chosenId,
              revision,
            })
          : null
        if (!since && sessionId && activeReview) recordReviewFocus(sessionId, activeReview.proposalId)

        const annotations = activeReview
          ? reviewSvc.listAnnotations(binding, activeReview.proposalId, activeReview.revision)
          : []

        sendJson(res, 200, {
          changeToken,
          projectRoot: binding.projectRoot,
          knownProjects,
          proposals,
          activeReview,
          annotations,
          lastAnnotationEdit: activeReview ? getReviewAnnotationEdit(db, activeReview.revisionId) : null,
        })
      },
    })

    const d5 = webServer.register({
      kind: 'exact',
      path: CODE_RULER_REVIEWS_ANNOTATE_PATH,
      handler: async (req, res) => {
        if (rejectIfUnauthorized(req, res)) return
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST')
          return
        }
        const bodyRes = await readJsonBody(req)
        if (!bodyRes.ok) {
          sendJson(res, bodyRes.status, { code: bodyRes.code, message: bodyRes.message })
          return
        }
        const body = bodyRes.data
        const db = getStorage()
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
        const binding = resolveBindingForRequest({
          sessionId,
          projectRoot: typeof body.projectRoot === 'string' ? body.projectRoot : null,
        })
        if (!binding) {
          sendJson(res, 400, { code: 'missing_workspace', message: 'Cannot resolve workspace for session/project.' })
          return
        }
        annotationQueue.recoverInterrupted()
        const action = typeof body.action === 'string' ? body.action.trim() : 'add'
        const annotationId = typeof body.annotationId === 'string' ? body.annotationId.trim() : ''
        const proposalId = typeof body.proposalId === 'string' ? body.proposalId.trim() : ''
        const revision = Number(body.revision)
        const kind = body.kind === 'mark' || body.kind === 'note' || body.kind === 'question' ? body.kind : undefined
        const comment = typeof body.comment === 'string' ? body.comment.trim() : ''
        if (comment.length > 16_000) {
          sendJson(res, 400, { code: 'annotation_too_long', message: '批注内容超过 16,000 字符。' })
          return
        }
        const reviewSvc = new HunkReviewService(db)

        if (action === 'process' || action === 'process_all') {
          const digest = typeof body.digest === 'string' ? body.digest.trim() : ''
          if (!sessionId || !proposalId || !digest || !Number.isInteger(revision) || revision <= 0 ||
              (action === 'process' && !annotationId)) {
            sendJson(res, 400, {
              code: 'invalid_annotation_request',
              message: '处理批注需要当前项目会话和最新的提案修订。',
            })
            return
          }
          const result = annotationQueue.enqueue(binding, {
            proposalId,
            revision,
            digest,
            sessionId,
            ...(action === 'process' ? { annotationId } : {}),
          })
          sendJson(res, result.ok ? 200 : result.status, result)
          return
        }

        if (action === 'delete' || action === 'update') {
          const current = annotationId ? reviewSvc.getAnnotation(binding, annotationId) : null
          if (!current) {
            sendJson(res, 404, { code: 'not_found', message: 'Annotation not found in this workspace.' })
            return
          }
          if (current.status === 'queued' || current.status === 'processing') {
            sendJson(res, 409, { code: 'annotation_processing', message: '该批注正在处理，请稍后重试。' })
            return
          }
          if (action === 'delete') {
            reviewSvc.deleteAnnotation(annotationId)
            sendJson(res, 200, { ok: true, deleted: true, annotationId })
            return
          }
          const updated = reviewSvc.updateAnnotation(annotationId, comment, kind)
          if (!updated) {
            sendJson(res, 409, { code: 'annotation_read_only', message: '当前批注不可编辑。' })
            return
          }
          sendJson(res, 200, { ok: true, annotation: updated })
          return
        }

        const filePath = typeof body.filePath === 'string' ? body.filePath : ''
        if (action !== 'add' || !proposalId || !Number.isInteger(revision) || revision <= 0 || (!kind && !comment)) {
          sendJson(res, 400, {
            code: 'bad-request',
            message: 'A valid annotation action, proposalId, revision and kind or comment are required.',
          })
          return
        }

        try {
          const annotation = reviewSvc.addAnnotation(binding, {
            proposalId,
            revision,
            filePath,
            hunkIndex: typeof body.hunkIndex === 'number' && Number.isInteger(body.hunkIndex) ? body.hunkIndex : null,
            lineSide:
              body.lineSide === 'old' || body.lineSide === 'new' || body.lineSide === 'context'
                ? (body.lineSide as AnnotationLineSide)
                : null,
            lineNumber: typeof body.lineNumber === 'number' && Number.isInteger(body.lineNumber) ? body.lineNumber : null,
            startOffset: typeof body.startOffset === 'number' ? body.startOffset : null,
            endOffset: typeof body.endOffset === 'number' ? body.endOffset : null,
            focusStartOffset: typeof body.focusStartOffset === 'number' ? body.focusStartOffset : null,
            focusEndOffset: typeof body.focusEndOffset === 'number' ? body.focusEndOffset : null,
            quote: typeof body.quote === 'string' ? body.quote : null,
            kind,
            comment,
          })
          sendJson(res, 200, { ok: true, annotation })
        } catch (error) {
          sendJson(res, 400, {
            code: 'invalid_annotation_range',
            message: error instanceof Error ? error.message : 'Invalid annotation range.',
          })
        }
      },
    })

    const d6 = webServer.register({
      kind: 'exact',
      path: CODE_RULER_REVIEWS_ACTION_PATH,
      handler: async (req, res) => {
        if (rejectIfUnauthorized(req, res)) return
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST')
          return
        }
        const bodyRes = await readJsonBody(req)
        if (!bodyRes.ok) {
          sendJson(res, bodyRes.status, { code: bodyRes.code, message: bodyRes.message })
          return
        }
        const body = bodyRes.data
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : undefined
        const binding = resolveBindingForRequest({
          sessionId: sessionId ?? null,
          projectRoot: typeof body.projectRoot === 'string' ? body.projectRoot : null,
        })
        if (!binding) {
          sendJson(res, 400, { code: 'missing_workspace', message: 'Cannot resolve workspace for review action.' })
          return
        }

        const action = typeof body.action === 'string' ? body.action.trim() : ''
        const proposalId = typeof body.proposalId === 'string' ? body.proposalId.trim() : ''
        const revision = Number(body.revision)
        const digest = typeof body.digest === 'string' ? body.digest.trim() : ''
        if (!proposalId || !Number.isInteger(revision) || revision <= 0 || !digest) {
          sendJson(res, 400, {
            code: 'bad-request',
            message: 'proposalId, positive integer revision, and digest are required.',
          })
          return
        }

        const reviewSvc = new HunkReviewService(getStorage())
        annotationQueue.recoverInterrupted()
        if (reviewSvc.listAnnotations(binding, proposalId, revision).some(
          (annotation) => annotation.status === 'queued' || annotation.status === 'processing',
        )) {
          sendJson(res, 409, { code: 'annotation_processing', message: '请等待当前批注处理完成。' })
          return
        }

        if (action === 'approve_all') {
          const result = reviewSvc.approveAllAndApply(binding, {
            proposalId,
            revision,
            digest,
            comment: typeof body.comment === 'string' ? body.comment : undefined,
            sessionId,
          })
          sendJson(res, result.ok ? 200 : result.status, result)
          return
        }

        if (action === 'approve_selected') {
          const rawHunks = Array.isArray(body.selectedHunks) ? body.selectedHunks : []
          const selectedHunks: SelectedHunkRef[] = []
          for (const item of rawHunks) {
            if (typeof item !== 'object' || item === null || Array.isArray(item)) {
              sendJson(res, 400, { code: 'bad-request', message: 'selectedHunks entries must be { path, hunkIndex }.' })
              return
            }
            const rec = item as Record<string, unknown>
            if (typeof rec.path !== 'string' || !Number.isInteger(Number(rec.hunkIndex))) {
              sendJson(res, 400, { code: 'bad-request', message: 'selectedHunks entries require path and integer hunkIndex.' })
              return
            }
            selectedHunks.push({ path: rec.path, hunkIndex: Number(rec.hunkIndex) })
          }
          const result = reviewSvc.approveSelectedHunks(binding, {
            proposalId,
            revision,
            digest,
            selectedHunks,
            comment: typeof body.comment === 'string' ? body.comment : undefined,
            sessionId,
          })
          sendJson(res, result.ok ? 200 : result.status, result)
          return
        }

        if (action === 'return_to_spec') {
          const result = reviewSvc.returnWithAnnotations(binding, {
            proposalId,
            revision,
            digest,
            generalComment: typeof body.generalComment === 'string' ? body.generalComment : undefined,
            feedbackInConversation: body.feedbackInConversation === true,
            sessionId,
          })
          sendJson(res, result.ok ? 200 : result.status, result)
          return
        }

        sendJson(res, 400, {
          code: 'bad-request',
          message: `Unsupported review action '${action}'. Expected approve_all, approve_selected, or return_to_spec.`,
        })
      },
    })

    const d7 = webServer.register({
      kind: 'exact',
      path: CODE_RULER_ARCHIVES_PATH,
      handler: (req, res) => {
        if (rejectIfUnauthorized(req, res)) return
        if (req.method !== 'GET') {
          sendMethodNotAllowed(res, 'GET')
          return
        }
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const sessionId = url.searchParams.get('sessionId')
        const projectRoot = url.searchParams.get('projectRoot')
        const docPath = url.searchParams.get('path')?.trim() || undefined

        const archives = new ArchiveService(getStorage())
        const knownProjects = archives.listKnownProjects()
        const binding = resolveBindingForRequest({ sessionId, projectRoot })
        if (!binding) {
          sendJson(res, 200, {
            projectRoot: null,
            knownProjects,
            configured: false,
            configPath: null,
            projectConfig: null,
            documents: [],
            precedents: [],
            cases: [],
            activeDocument: null,
          })
          return
        }

        const overview = archives.listArchives(binding)
        const targetPath = docPath ?? overview.documents[0]?.path
        const activeDocument = targetPath ? archives.getDocumentDetail(binding, targetPath, overview) : null

        sendJson(res, 200, {
          projectRoot: binding.projectRoot,
          knownProjects,
          ...overview,
          activeDocument,
        })
      },
    })

    const d8 = webServer.register({
      kind: 'exact',
      path: CODE_RULER_ARCHIVES_SAVE_PATH,
      handler: async (req, res) => {
        if (rejectIfUnauthorized(req, res)) return
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST')
          return
        }
        const bodyRes = await readJsonBody(req, MAX_CONTENT_BODY_BYTES)
        if (!bodyRes.ok) {
          sendJson(res, bodyRes.status, { code: bodyRes.code, message: bodyRes.message })
          return
        }
        const body = bodyRes.data
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : undefined
        const binding = resolveBindingForRequest({
          sessionId: sessionId ?? null,
          projectRoot: typeof body.projectRoot === 'string' ? body.projectRoot : null,
        })
        if (!binding) {
          sendJson(res, 400, { code: 'missing_workspace', message: 'Cannot resolve workspace for archive save.' })
          return
        }

        const path = typeof body.path === 'string' ? body.path : ''
        const content = typeof body.content === 'string' ? body.content : ''
        const rationale = typeof body.rationale === 'string' ? body.rationale : ''
        const mode = body.mode === 'apply_now' ? 'apply_now' : 'propose'
        const category = typeof body.category === 'string' ? (body.category as ArchiveCategory) : undefined

        const archives = new ArchiveService(getStorage())
        const resSave = archives.saveDocument(binding, {
          path,
          content,
          title: typeof body.title === 'string' ? body.title : undefined,
          category,
          description: typeof body.description === 'string' ? body.description : undefined,
          rationale,
          mode,
          registerInSpecFiles: body.registerInSpecFiles === true,
          protectWithApproval: body.protectWithApproval === true,
          sessionId,
        })
        sendJson(res, resSave.ok ? 200 : resSave.status, resSave)
      },
    })

    const d9 = webServer.register({
      kind: 'exact',
      path: CODE_RULER_ARCHIVES_PRECEDENT_PATH,
      handler: async (req, res) => {
        if (rejectIfUnauthorized(req, res)) return
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST')
          return
        }
        const bodyRes = await readJsonBody(req)
        if (!bodyRes.ok) {
          sendJson(res, bodyRes.status, { code: bodyRes.code, message: bodyRes.message })
          return
        }
        const body = bodyRes.data
        const binding = resolveBindingForRequest({
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
          projectRoot: typeof body.projectRoot === 'string' ? body.projectRoot : null,
        })
        if (!binding) {
          sendJson(res, 400, { code: 'missing_workspace', message: 'Cannot resolve workspace for precedent update.' })
          return
        }
        const precedentId = typeof body.precedentId === 'string' ? body.precedentId : ''
        const action = body.action === 'revoke' ? 'revoke' : body.action === 'update_ruling' ? 'update_ruling' : null
        if (!action) {
          sendJson(res, 400, { code: 'bad-request', message: "action must be 'revoke' or 'update_ruling'." })
          return
        }

        const archives = new ArchiveService(getStorage())
        const resPrec = archives.updatePrecedent(binding.projectRoot, {
          precedentId,
          action,
          rulingText: typeof body.rulingText === 'string' ? body.rulingText : undefined,
        })
        sendJson(res, resPrec.ok ? 200 : resPrec.status, resPrec)
      },
    })

    return () => {
      d1()
      d2()
      d3()
      disposePendingReviews()
      d4()
      d5()
      d6()
      disposeReviewQuestion()
      annotationQueue.dispose()
      d7()
      d8()
      d9()
    }
  }

  const fallbackDisposers: Array<() => void> = []
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer', 'connection'], (webCtx) => mountRoutes(webCtx))
  } else if (resolveHostService(ctx, 'webServer')) {
    fallbackDisposers.push(mountRoutes(ctx))
  }

  return () => {
    while (fallbackDisposers.length > 0) {
      try {
        fallbackDisposers.pop()?.()
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}
