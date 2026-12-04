import { checkMemorySqlite } from './probe.mjs'

export const name = 'sdd-m0-host'
export const inject = ['commands']

export function apply(ctx) {
  ctx.commands.register({
    name: 'sdd-m0-probe',
    description: '检查当前 DSH 宿主能否在内存中使用 SQLite。',
    handler: async ({ rawInput }) => {
      if (rawInput.trim()) {
        return { kind: 'error', text: '此探针不接收参数。' }
      }
      try {
        const result = await checkMemorySqlite()
        return { kind: 'success', text: JSON.stringify(result) }
      } catch {
        return { kind: 'error', text: '当前宿主未通过 node:sqlite 内存读写探针。' }
      }
    },
  })
}
