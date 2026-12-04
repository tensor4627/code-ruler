import type { DshPluginContext, DshToolExecution, DshToolGuardDenial } from '../host/dsh-types.ts'

export const name = 'sdd-drift-guard'
export const inject = ['tools'] as const

export const DRIFT_READONLY_DENIED_CODE = 'DRIFT_READONLY_DENIED'

export const DRIFT_ALLOWED_TOOLS = new Set<string>([
  'read',
  'glob',
  'grep',
  'sdd_status',
  'sdd_query_cases',
  'sdd_submit_audit',
])

export function evaluateDriftToolGuard(execution: Readonly<DshToolExecution>): DshToolGuardDenial | undefined {
  if (DRIFT_ALLOWED_TOOLS.has(execution.name)) {
    return undefined
  }
  return {
    reason: `Drift read-only auditor cannot invoke tool "${execution.name}". Allowed tools: ${[...DRIFT_ALLOWED_TOOLS].join(', ')}.`,
    info: {
      name: 'DriftReadOnlyGuard',
      code: DRIFT_READONLY_DENIED_CODE,
      reason: `Blocked non-readonly tool "${execution.name}" inside Drift scope.`,
    },
  }
}

export function apply(ctx: DshPluginContext): void {
  const tools = ctx.tools
  if (!tools) return

  // Monotonic execution guard scoped to the preset/agent mounting this plugin.
  tools.guard(evaluateDriftToolGuard)

  // Also hide any currently visible non-allowlisted global tools when restrict() is supported.
  if (typeof tools.restrict === 'function' && typeof tools.schemas === 'function') {
    const globalNames = tools
      .schemas()
      .map((s) => s.name)
      .filter((toolName) => !DRIFT_ALLOWED_TOOLS.has(toolName))
    if (globalNames.length > 0) {
      try {
        tools.restrict({ deny: globalNames })
      } catch {
        // Ignore if ctx is not an agent scope or tool list changed concurrently; guard() still enforces monotonically.
      }
    }
  }
}
