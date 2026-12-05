import { randomUUID } from 'node:crypto'
import { RoleSettingsService } from '../config/role-settings.ts'
import type { ProjectBinding } from '../proposals/service.ts'
import { resolveRoleModel, type ModelRoute } from '../roles/model-policy.ts'
import type { StateDatabase } from '../storage/db.ts'
import { resolveHostService, type DshLlmRuntime, type DshPluginContext } from './dsh-types.ts'

export interface ReviewSpecMessage {
  readonly role: 'user' | 'assistant'
  readonly text: string
}

interface ReviewSpecRequest {
  readonly system: string
  readonly messages: readonly ReviewSpecMessage[]
  readonly signal: AbortSignal
  readonly maxTokens?: number
  readonly route?: ModelRoute
}

interface StreamChunk {
  readonly type: string
  readonly text?: string
  readonly index?: number
  readonly block?: { readonly type: string; readonly text?: string }
  readonly reason?: { readonly kind: string; readonly failure?: { readonly message?: string } }
}

type ModelInput = { readonly content: readonly { readonly type: 'text'; readonly text: string }[] } & (
  | { readonly role: 'user' }
  | {
      readonly role: 'assistant'
      readonly id: string
      readonly source: { readonly kind: 'model'; readonly provider: string; readonly model: string }
    }
)

interface ReviewLlmRuntime extends DshLlmRuntime {
  stream(options: {
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: string
    readonly system: string
    readonly messages: readonly ModelInput[]
    readonly tools: readonly []
    readonly signal: AbortSignal
    readonly maxTokens?: number
  }): AsyncIterable<StreamChunk>
}

function findSessionRoute(ctx: DshPluginContext, db: StateDatabase, sessionId: string): ModelRoute {
  const agent = resolveHostService(ctx, 'agents')?.get(sessionId)
  const liveRoute = agent?.model?.current?.() ?? agent?.session?.requestHeader?.()?.config ?? agent?.options
  if (liveRoute?.provider && liveRoute.model) {
    return { provider: liveRoute.provider, model: liveRoute.model, reasoningEffort: liveRoute.reasoningEffort }
  }
  const recorded = db.stmt(`
    SELECT provider, model FROM token_usage_events
    WHERE session_id = ?
    ORDER BY created_at DESC LIMIT 1
  `).get(sessionId) as { provider: string; model: string } | undefined
  return recorded ?? { provider: '', model: '' }
}

export function parseReviewSpecOverride(raw: unknown): ModelRoute | undefined {
  if (raw == null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('模型选择格式不正确。')
  const fields = raw as Record<string, unknown>
  const provider = typeof fields.provider === 'string' ? fields.provider.trim() : ''
  const model = typeof fields.model === 'string' ? fields.model.trim() : ''
  const reasoningEffort = typeof fields.reasoningEffort === 'string' ? fields.reasoningEffort.trim() : undefined
  if (!provider || !model || provider.length > 200 || model.length > 400 ||
      (fields.reasoningEffort != null && (!reasoningEffort || reasoningEffort.length > 100))) {
    throw new Error('请选择可用的模型及推理档位。')
  }
  return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
}

export async function resolveReviewSpecRoute(
  ctx: DshPluginContext,
  db: StateDatabase,
  binding: ProjectBinding,
  sessionId: string,
  override?: ModelRoute,
  signal?: AbortSignal,
): Promise<ModelRoute> {
  const parentRoute = findSessionRoute(ctx, db, sessionId)
  const overrides = new RoleSettingsService(db).getEffectiveOverrides(binding.projectRoot, 'spec')
  const configured = overrides.projectUserOverride ?? overrides.profileUserOverride
  const allowedRoutes = [parentRoute]
  if (configured?.mode !== 'inherit' && configured?.provider && configured?.model) {
    allowedRoutes.push({ provider: configured.provider, model: configured.model })
  }
  if (override) {
    const llm = resolveHostService(ctx, 'llm')
    if (!llm?.listProviders().some((item) => item.id === override.provider)) {
      throw new Error('所选模型提供方当前不可用。')
    }
    if (llm.resolveCallConfig) {
      await llm.resolveCallConfig(override, signal)
    } else {
      const models = await llm.listModels(override.provider)
      if (!models.some((model) => model.id === override.model)) throw new Error('所选模型当前不可用。')
      if (override.reasoningEffort && llm.resolveModelInfo) {
        const info = await llm.resolveModelInfo(override.provider, override.model, signal)
        if (info.reasoning?.efforts && !info.reasoning.efforts.some((effort) => effort.id === override.reasoningEffort)) {
          throw new Error('所选模型不支持该推理档位。')
        }
      }
    }
    allowedRoutes.push(override)
  }
  const route = resolveRoleModel({
    role: 'spec',
    parentRoute,
    ...overrides,
    explicit: override,
    sessionPolicy: { allowedRoutes },
  })
  if (!route.ok) throw new Error(route.message)
  if (!route.effective.provider || !route.effective.model) {
    throw new Error('当前会话还没有可继承的模型。请为 Spec 选择模型，或先在会话中选择模型。')
  }
  return route.effective
}

export async function* streamReviewSpec(
  ctx: DshPluginContext,
  db: StateDatabase,
  binding: ProjectBinding,
  sessionId: string,
  request: ReviewSpecRequest,
): AsyncGenerator<string> {
  const llm = resolveHostService(ctx, 'llm') as ReviewLlmRuntime | undefined
  if (!llm?.stream) throw new Error('DSH 的模型服务目前未就绪。')

  const route = request.route ?? await resolveReviewSpecRoute(ctx, db, binding, sessionId)
  const { provider, model } = route
  const messages = request.messages.map(({ role, text }): ModelInput => {
    const content = [{ type: 'text', text }] as const
    return role === 'user'
      ? { role, content }
      : { role, content, id: randomUUID(), source: { kind: 'model', provider, model } }
  })
  const streamedBlocks = new Set<number>()
  let finished = false
  for await (const chunk of llm.stream({
    ...route,
    system: request.system,
    messages,
    tools: [],
    signal: request.signal,
    ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
  })) {
    if (chunk.type === 'text-delta' && chunk.text) {
      if (chunk.index !== undefined) streamedBlocks.add(chunk.index)
      yield chunk.text
    }
    if (chunk.type === 'block-end' && chunk.index !== undefined && !streamedBlocks.has(chunk.index)
      && chunk.block?.type === 'text' && chunk.block.text) {
      yield chunk.block.text
    }
    if (chunk.type === 'finish') {
      const reason = chunk.reason
      if (reason?.kind === 'error' || reason?.kind === 'aborted') {
        throw new Error(reason.failure?.message || 'Spec 未能完成这次请求。')
      }
      if (reason?.kind === 'max-tokens') throw new Error('Spec 的输出达到了长度限制。')
      finished = reason?.kind === 'stop'
    }
  }
  if (!finished) throw new Error('Spec 的回应提前中断。')
}
