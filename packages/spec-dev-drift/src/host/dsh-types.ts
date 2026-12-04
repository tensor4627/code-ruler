/**
 * Local structural TypeScript contracts mirroring DSH 0.2.2-rc.3 host APIs
 * (derived from handoff/references/dsh/contracts/*.d.ts) without runtime deps.
 */

export interface DshCommandResult {
  readonly kind: 'success' | 'error'
  readonly text?: string
  readonly recordInput?: boolean
  readonly sourceEventSeq?: number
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
}

export interface DshPluginContext {
  readonly commands: DshCommandsService
  readonly effect?: (callback: () => void | (() => void)) => void
  readonly on?: (event: string, listener: () => void) => () => void
}
