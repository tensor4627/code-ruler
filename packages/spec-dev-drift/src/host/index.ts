import { attachUsageListener } from '../analytics/usage.ts'
import { createBundledSkillProvider } from '../roles/skill-provider.ts'
import { resolveDefaultDataDir, StateDatabase } from '../storage/db.ts'
import { registerSddCommand } from './commands.ts'
import { registerAutoDispatch } from './dispatch.ts'
import { resolveHostService, type DshPluginContext } from './dsh-types.ts'
import { registerCodeRulerHttpApi } from './http-api.ts'
import type { M0DiagnosticsController } from './m0-diagnostics.ts'
import { registerSddTools } from './tools.ts'
import { TrustedApprovalAdapter } from './trusted-approval.ts'

export const name = 'spec-dev-drift-host'
export const inject = ['commands'] as const

export function apply(ctx: DshPluginContext): void {
  let storage: StateDatabase | null = null
  let diagnostics: M0DiagnosticsController | undefined
  let disposed = false
  const approval = new TrustedApprovalAdapter()
  const fallbackDisposers: Array<() => void> = []

  const getStorage = (): StateDatabase => {
    if (!storage) {
      storage = new StateDatabase(resolveDefaultDataDir())
    }
    return storage
  }

  const cleanup = (): void => {
    disposed = true
    while (fallbackDisposers.length > 0) {
      const dispose = fallbackDisposers.pop()
      try {
        dispose?.()
      } catch {
        // Ignore disposer errors during host teardown.
      }
    }
    diagnostics?.close()
    diagnostics = undefined
    if (storage) {
      storage.close()
      storage = null
    }
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => cleanup)
  } else if (typeof ctx.on === 'function') {
    ctx.on('dispose', cleanup)
  }

  // 1. Register human-facing /sdd command
  fallbackDisposers.push(registerSddCommand(ctx, getStorage, approval))

  // 2. Register bundled role skills (sdd-spec, sdd-dev, sdd-drift) when skills registry is mounted
  if (typeof ctx.inject === 'function') {
    ctx.inject(['skills'], (skillCtx) => {
      return skillCtx.skills?.registerProvider(createBundledSkillProvider)
    })
  } else {
    const skills = resolveHostService(ctx, 'skills')
    if (skills) {
      fallbackDisposers.push(skills.registerProvider(createBundledSkillProvider))
    }
  }

  // 3. Register non-authorizing model tools when tools service is mounted
  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools'], (toolCtx) => {
      return registerSddTools(toolCtx, getStorage)
    })
  } else if (resolveHostService(ctx, 'tools')) {
    fallbackDisposers.push(registerSddTools(ctx, getStorage))
  }

  // 4. Register dynamic auto-dispatch prompt + sdd_dispatch tool (level-1 roles + level-2 helpers)
  fallbackDisposers.push(registerAutoDispatch(ctx, getStorage))

  // 5. Attach real Host session/event token usage listener (idempotent by session_id + event_seq)
  fallbackDisposers.push(attachUsageListener(ctx, getStorage))

  // 6. Mount authenticated HTTP routes (/code-ruler/state, /code-ruler/analytics, ...)
  fallbackDisposers.push(registerCodeRulerHttpApi(ctx, getStorage))

  if (process.env.SDD_M0_DIAGNOSTICS === '1') {
    fallbackDisposers.push(
      ctx.commands.register({
        name: 'sdd-m0-store',
        description: 'M0 持久化、可信确认与只读审计诊断（仅在 SDD_M0_DIAGNOSTICS=1 时启用）。',
        input: { hint: 'selftest | crash-after-decision | crash-after-file | recover | status | auth-demo | auth-demo-stale | drift-audit-probe' },
        handler: async (invocation) => {
          if (!diagnostics) {
            const { M0DiagnosticsController } = await import('./m0-diagnostics.ts')
            if (disposed) return { kind: 'error', text: 'CodeRuler 已卸载。' }
            diagnostics ??= new M0DiagnosticsController()
          }
          return diagnostics.handleInvocation(ctx, invocation)
        },
      }),
    )
  }
}
