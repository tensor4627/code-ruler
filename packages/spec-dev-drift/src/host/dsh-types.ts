/**
 * Local structural TypeScript contracts mirroring DSH 0.2.2-rc.3 host APIs
 * (derived from handoff/references/dsh/contracts/*.d.ts and upstream rc.3 source)
 * with zero external runtime dependencies.
 */

export interface DshCommandResult {
  readonly kind: 'success' | 'error'
  readonly text?: string
  readonly recordInput?: boolean
  readonly sourceEventSeq?: number
}

export interface DshAgentSessionHeader {
  readonly id: string
  readonly cwd?: string
  readonly origin?: string
  readonly parentSession?: string
  readonly agentPreset?: string
  readonly delegationDepth?: number
}

export interface DshSessionEpochHeader {
  readonly config: {
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: string
    readonly maxTokens?: number
  }
  readonly adapterDefaults?: {
    readonly reasoningEffort?: boolean
  }
  readonly tools?: ReadonlyArray<{ readonly name: string }>
}

export interface DshAgentSession {
  readonly id: string
  readonly header: DshAgentSessionHeader
  readonly requestHeader?: () => DshSessionEpochHeader | undefined
}

export interface DshAgentModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

export interface DshAgentLike {
  readonly id: string
  readonly session?: DshAgentSession
  readonly options?: {
    readonly provider?: string
    readonly model?: string
    readonly reasoningEffort?: string
    readonly maxTokens?: number
    readonly subagentDepth?: number
  }
  readonly model?: {
    current(): Readonly<DshAgentModelSelection> | undefined
    select(selection: Readonly<DshAgentModelSelection>): void
  }
  readonly ctx?: DshPluginContext
}

export interface DshCommandInvocation {
  readonly commandId: string
  readonly agent: unknown
  readonly rawInput: string
  readonly attachments: readonly unknown[]
  readonly signal: AbortSignal
}

export interface DshCommandDefinition {
  readonly definitionId?: string
  readonly name: string
  readonly description: string
  readonly input?: {
    readonly hint?: string
    readonly attachments?: unknown
  }
  readonly recordInput?: boolean
  readonly handler: (invocation: DshCommandInvocation) => DshCommandResult | Promise<DshCommandResult>
}

export interface DshCommandsService {
  register(definition: DshCommandDefinition): () => void
  list?(agent: unknown): ReadonlyArray<{ readonly name: string; readonly description: string }>
}

export interface DshSkillInvocationPolicy {
  readonly modelInvocable: boolean
  readonly userInvocable: boolean
}

export interface DshSkillResourceBase {
  readonly kind: 'directory'
  readonly path: string
}

export interface DshSkillCandidate {
  readonly name: string
  readonly description: string
  readonly invocation: DshSkillInvocationPolicy
  readonly provider: string
  readonly source: 'bundled' | 'project' | 'user' | 'runtime' | string
  readonly resourceBase?: DshSkillResourceBase
  readonly rank: number
  readonly locator?: URL | string
}

export interface DshSkillDefinition {
  readonly name: string
  readonly description: string
  readonly invocation: DshSkillInvocationPolicy
  readonly provider: string
  readonly source: string
  readonly resourceBase?: DshSkillResourceBase
  readonly content: string
}

export interface DshSkillProvider {
  readonly name: string
  list(scope?: unknown): Promise<readonly DshSkillCandidate[]>
  get(candidate: DshSkillCandidate): Promise<DshSkillDefinition>
}

export interface DshSkillRegistry {
  registerProvider(factory: () => DshSkillProvider): () => void
  list?(options?: unknown): Promise<readonly DshSkillCandidate[]>
  snapshot?(options?: unknown): Promise<{
    readonly skills: readonly DshSkillCandidate[]
    readonly complete?: boolean
  }>
}

export interface DshToolOutputDefinition {
  readonly schema: Record<string, unknown>
  readonly render: (args: unknown, value: unknown) => Array<{ readonly type: 'text'; readonly text: string }>
}

export interface DshToolExecution {
  readonly callId: string
  readonly name: string
  readonly arguments: unknown
  readonly agent?: unknown
  readonly signal: AbortSignal
}

export interface DshToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: DshToolOutputDefinition
  readonly execute: (args: unknown, exec: DshToolExecution) => Promise<unknown>
  readonly isConcurrencySafe?: (args: unknown) => boolean
}

export interface DshToolGuardDenial {
  readonly reason: string
  readonly info?: {
    readonly name: string
    readonly code: string
    readonly reason?: string
  }
}

export type DshToolGuard = (execution: Readonly<DshToolExecution>) => string | DshToolGuardDenial | undefined

export interface DshToolsService {
  register(definition: DshToolDefinition): () => void
  guard(guard: DshToolGuard): () => void
  restrict?(filter: { readonly allow?: readonly string[]; readonly deny?: readonly string[] }): () => void
  schemas?(scope?: unknown): ReadonlyArray<{ readonly name: string; readonly description?: string }>
  definitions?(scope?: unknown): ReadonlyArray<DshToolDefinition>
  checkGuards?(exec: DshToolExecution): DshToolGuardDenial | undefined
}

export interface DshUserQuestionOption {
  readonly label: string
  readonly description?: string
}

export interface DshUserQuestionApprovalIntent {
  readonly kind: 'approval'
  readonly approve: string
  readonly reject: string
  readonly always?: string
  readonly subject?: { readonly name: string; readonly icon?: string }
}

export interface DshUserQuestionItem {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly header?: string
  readonly options?: readonly DshUserQuestionOption[]
  readonly multiSelect?: boolean
  readonly intent?: DshUserQuestionApprovalIntent
}

export interface DshUserQuestionAnswer {
  readonly answers: ReadonlyArray<{
    readonly id: string
    readonly selected: readonly string[]
    readonly custom?: string
  }>
}

export interface DshUserQuestionsService {
  ask(request: {
    readonly questions: readonly DshUserQuestionItem[]
    readonly agent?: unknown
    readonly signal?: AbortSignal
  }): Promise<DshUserQuestionAnswer>
}

export interface DshWorkingDirectoryService {
  get(session: DshAgentSession): string
}

export interface DshAgentsRegistry {
  get(id: string): DshAgentLike | undefined
}

export interface DshAgentPresetsRegistry {
  list(): Promise<ReadonlyArray<{
    readonly id: string
    readonly name?: string
    readonly description?: string
    readonly order?: number
    readonly broken?: string
  }>>
  resolve(id?: string): Promise<{ readonly id: string; readonly broken?: string }>
  inspectCompositions?(ctx?: unknown): ReadonlyArray<{
    readonly id: string
    readonly modules: readonly unknown[]
    readonly leakedServices: readonly unknown[]
  }>
}

export interface DshSubagentResult {
  readonly output: ReadonlyArray<{ readonly type: string; readonly text?: string }>
  readonly diagnostic?: string
  readonly stopReason: string
}

export interface DshSubagentActivation {
  readonly childId: string
  readonly name: string
  readonly result: Promise<DshSubagentResult>
  dispose(): Promise<void>
}

export interface DshSubagentRuntime {
  startActivation(spec: {
    readonly provider: string
    readonly label: string
    readonly name?: string
    readonly agentPreset?: string
    readonly cwd?: string
    readonly maxDepth?: number
    readonly delivery: 'parent' | 'caller'
    readonly parent: unknown
    readonly signal: AbortSignal
    readonly prompt: ReadonlyArray<{ readonly type: 'text'; readonly text: string }>
    readonly agentOptions?: {
      readonly provider?: string
      readonly model?: string
      readonly reasoningEffort?: string
      readonly maxTokens?: number
    }
  }): Promise<DshSubagentActivation>
}

export interface DshLlmResolvedModel {
  readonly provider: string
  readonly id: string
  readonly name?: string
  readonly reasoning?: {
    readonly efforts?: ReadonlyArray<{ readonly id: string; readonly name?: string }>
    readonly defaultEffort?: string
  }
}

export interface DshLlmRuntime {
  listProviders(): ReadonlyArray<{ readonly id: string; readonly name: string }>
  listModels(provider: string): Promise<ReadonlyArray<{ readonly provider: string; readonly id: string; readonly name: string }>>
  resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<DshLlmResolvedModel>
  resolveModel?(provider: string, model: string, signal?: AbortSignal): Promise<DshLlmResolvedModel>
  resolveCallConfig?(
    config: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string },
    signal?: AbortSignal,
  ): Promise<{ readonly provider: string; readonly model: string; readonly reasoningEffort?: string }>
}

export interface DshSystemPromptAssembleContext {
  readonly scope?: unknown
  readonly agent?: DshAgentLike
}

export interface DshSystemPromptSection {
  readonly name: string
  readonly order: number
  readonly text: string | ((context: DshSystemPromptAssembleContext) => string)
  readonly interpolate?: boolean
}

export interface DshSystemPromptService {
  section(definition: DshSystemPromptSection): () => void
  context?(definition: DshSystemPromptSection): () => void
  getSectionOrder?(name: string): number
}

export interface DshHttpIncomingRequest {
  readonly method?: string
  readonly url?: string
  readonly headers: Record<string, string | string[] | undefined>
}

export interface DshHttpServerResponse {
  statusCode: number
  setHeader(name: string, value: string): void
  end(chunk?: string | Uint8Array): void
}

export interface DshWebServerService {
  register(route: {
    readonly kind: 'exact' | 'prefix'
    readonly path: string
    readonly handler: (req: DshHttpIncomingRequest & AsyncIterable<Buffer>, res: DshHttpServerResponse) => void | Promise<void>
  }): () => void
}

export interface DshConnectionService {
  requestRejection(request: { readonly headers: Record<string, string | string[] | undefined> }): 401 | 403 | undefined
}

export interface DshPluginContext {
  readonly commands: DshCommandsService
  readonly skills?: DshSkillRegistry
  readonly tools?: DshToolsService
  readonly userQuestions?: DshUserQuestionsService
  readonly workingDirectory?: DshWorkingDirectoryService
  readonly agents?: DshAgentsRegistry
  readonly agentPresets?: DshAgentPresetsRegistry
  readonly subagents?: DshSubagentRuntime
  readonly llm?: DshLlmRuntime
  readonly systemPrompt?: DshSystemPromptService
  readonly webServer?: DshWebServerService
  readonly connection?: DshConnectionService
  readonly inject?: (deps: readonly string[], callback: (ctx: DshPluginContext) => void | (() => void)) => void
  readonly get?: <T = unknown>(serviceName: string) => T | undefined
  readonly effect?: (callback: () => void | (() => void), label?: string) => void | (() => void)
  readonly on?: (event: string, listener: (...args: unknown[]) => void) => () => void
}

/**
 * Safely resolve an optional Cordis service without triggering Cordis's
 * uninjected-property getter error on real host Context instances.
 */
export function resolveHostService<K extends keyof DshPluginContext & string>(
  ctx: DshPluginContext,
  key: K,
): DshPluginContext[K] | undefined {
  if (typeof ctx.get === 'function') {
    return ctx.get<DshPluginContext[K]>(key)
  }
  return ctx[key]
}
