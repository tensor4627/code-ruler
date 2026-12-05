import { fetchControlPlaneState, type CatalogModelDto, type CatalogProviderDto } from './api.ts'
import { React, type ClientContext } from './runtime.ts'

export interface DiscussionModelRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

interface ReadonlyStore<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

interface NativeModel {
  readonly id: string
  readonly name: string
  readonly reasoning?: {
    readonly efforts: readonly { readonly id: string }[]
    readonly defaultEffort?: string
  }
}

interface NativeModelCatalog {
  readonly current: DiscussionModelRoute | null
  readonly groups: readonly { readonly id: string; readonly name: string; readonly models: readonly NativeModel[] }[]
  readonly failures: readonly { readonly id: string; readonly name: string; readonly message: string }[]
  readonly status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'
  readonly error: string | null
}

interface NativeModelDirectory {
  readonly store: ReadonlyStore<NativeModelCatalog>
  load(): Promise<NativeModelCatalog>
}

interface NativeModelDirectories {
  directoryFor(sessionId: string): NativeModelDirectory
}

interface DiscussionModels {
  readonly providers: readonly CatalogProviderDto[]
  readonly activeModel: DiscussionModelRoute | null
  readonly loading: boolean
  readonly error: string | null
}

const EMPTY_MODELS: DiscussionModels = { providers: [], activeModel: null, loading: false, error: null }

function readNativeModelCatalog(catalog: NativeModelCatalog): DiscussionModels {
  const groups = catalog.groups.map((group): CatalogProviderDto => ({
    id: group.id,
    name: group.name,
    models: group.models.map((model): CatalogModelDto => ({
      id: model.id,
      name: model.name,
      efforts: model.reasoning?.efforts.map(({ id }) => id) ?? [],
      defaultEffort: model.reasoning?.defaultEffort,
    })),
  }))
  const failures = catalog.failures.map(({ id, name, message }): CatalogProviderDto => ({ id, name, models: [], error: message }))
  return {
    providers: [...groups, ...failures],
    activeModel: catalog.current,
    loading: catalog.status === 'idle' || catalog.status === 'loading',
    error: catalog.error,
  }
}

/** Read the native DSH model directory without modifying the active conversation's selection. */
export function useDiscussionModels({ ctx, sessionId, projectRoot, enabled }: {
  readonly ctx: ClientContext
  readonly sessionId?: string
  readonly projectRoot?: string | null
  readonly enabled: boolean
}): DiscussionModels {
  const [models, setModels] = React.useState<DiscussionModels>(EMPTY_MODELS)

  React.useEffect(() => {
    if (!enabled) return
    setModels({ ...EMPTY_MODELS, loading: true })
    let live = true
    let unsubscribe: (() => void) | undefined
    const update = (state: DiscussionModels) => { if (live) setModels(state) }
    const fallback = async () => {
      try {
        const state = await fetchControlPlaneState(projectRoot ?? undefined)
        update({ ...EMPTY_MODELS, providers: state.catalog.providers })
      } catch (error) {
        update({ ...EMPTY_MODELS, error: error instanceof Error ? error.message : String(error) })
      }
    }
    const load = async () => {
      try {
        const directories = ctx.get?.<NativeModelDirectories>('modelDirectories')
        const directory = sessionId && directories?.directoryFor(sessionId)
        if (!directory) return await fallback()
        const read = () => update(readNativeModelCatalog(directory.store.getSnapshot()))
        unsubscribe = directory.store.subscribe(read)
        read()
        await directory.load()
        read()
      } catch {
        unsubscribe?.()
        unsubscribe = undefined
        if (live) await fallback()
      }
    }
    void load()
    return () => {
      live = false
      unsubscribe?.()
    }
  }, [ctx, sessionId, projectRoot, enabled])

  return enabled ? models : EMPTY_MODELS
}

type DiscussionSendMode = 'queue' | 'steer'
interface ConfigForms {
  get(namespace: string): ReadonlyStore<{ readonly value?: { readonly busyEnter?: DiscussionSendMode } }> | undefined
}

export function useDiscussionSendPreference(ctx: ClientContext): DiscussionSendMode {
  const [mode, setMode] = React.useState<DiscussionSendMode>('queue')

  React.useEffect(() => {
    const form = ctx.get?.<ConfigForms>('configForms')?.get('ui-conversation')
    const read = () => setMode(form?.getSnapshot().value?.busyEnter === 'steer' ? 'steer' : 'queue')
    read()
    return form?.subscribe(read)
  }, [ctx])

  return mode
}
