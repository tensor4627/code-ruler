import type { DshPluginContext } from './dsh-types.ts'
import { M0DiagnosticsController } from './m0-diagnostics.ts'

export const name = 'spec-dev-drift-host'
export const inject = ['commands'] as const

export function apply(ctx: DshPluginContext): void {
  let diagnostics: M0DiagnosticsController | null = null

  const cleanup = (): void => {
    if (diagnostics) {
      diagnostics.close()
      diagnostics = null
    }
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => cleanup)
  } else if (typeof ctx.on === 'function') {
    ctx.on('dispose', cleanup)
  }

  if (process.env.SDD_M0_DIAGNOSTICS === '1') {
    ctx.commands.register({
      name: 'sdd-m0-store',
      description: 'M0 持久化与恢复诊断（仅在 SDD_M0_DIAGNOSTICS=1 时启用）。',
      input: { hint: 'selftest | crash-after-decision | crash-after-file | recover | status' },
      handler: ({ rawInput }) => {
        if (!diagnostics) {
          diagnostics = new M0DiagnosticsController()
        }
        return diagnostics.handleRawInput(rawInput)
      },
    })
  }
}
