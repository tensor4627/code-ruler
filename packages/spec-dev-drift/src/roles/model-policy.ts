export type SddRole = 'spec' | 'dev' | 'drift'

export interface ModelRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

export interface PartialModelOverride {
  readonly mode?: 'inherit' | 'explicit'
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
}

export interface SessionRoutePolicy {
  readonly allowedRoutes?: ReadonlyArray<{ readonly provider: string; readonly model: string }>
}

export interface CatalogModelCapabilities {
  readonly provider: string
  readonly model: string
  readonly hasCredential: boolean
  readonly supportedEfforts?: readonly string[]
}

export interface ResolveRoleModelInput {
  readonly role: SddRole
  readonly parentRoute: ModelRoute
  readonly sessionPolicy?: SessionRoutePolicy
  readonly explicit?: PartialModelOverride
  readonly projectUserOverride?: PartialModelOverride
  readonly profileUserOverride?: PartialModelOverride
  readonly catalog?: readonly CatalogModelCapabilities[]
}

export type ResolveRoleModelErrorCode =
  | 'INCOMPLETE_MODEL_OVERRIDE'
  | 'ROUTE_NOT_ALLOWED_FOR_SESSION'
  | 'MODEL_NOT_IN_CATALOG'
  | 'MISSING_CREDENTIAL'
  | 'UNSUPPORTED_REASONING_EFFORT'

export type ResolveRoleModelResult =
  | {
      readonly ok: true
      readonly role: SddRole
      readonly sourceLayer: 'explicit' | 'project' | 'profile' | 'inherit'
      readonly omitOverrideParams: boolean
      readonly crossProviderTransfer: boolean
      readonly effective: ModelRoute
      readonly spawnAgentOptions: Partial<ModelRoute>
    }
  | {
      readonly ok: false
      readonly role: SddRole
      readonly code: ResolveRoleModelErrorCode
      readonly message: string
      readonly suggestedFixes: readonly string[]
    }

function isEmptyOverride(ov: PartialModelOverride | undefined): boolean {
  if (!ov || ov.mode === 'inherit') return true
  return (
    ov.provider === undefined &&
    ov.model === undefined &&
    ov.reasoningEffort === undefined
  )
}

function selectWinningLayer(input: ResolveRoleModelInput): {
  readonly layer: 'explicit' | 'project' | 'profile' | 'inherit'
  readonly override: PartialModelOverride | undefined
} {
  if (!isEmptyOverride(input.explicit)) return { layer: 'explicit', override: input.explicit }
  if (!isEmptyOverride(input.projectUserOverride)) return { layer: 'project', override: input.projectUserOverride }
  if (!isEmptyOverride(input.profileUserOverride)) return { layer: 'profile', override: input.profileUserOverride }
  return { layer: 'inherit', override: undefined }
}

export function resolveRoleModel(input: ResolveRoleModelInput): ResolveRoleModelResult {
  const chosen = selectWinningLayer(input)

  if (chosen.layer === 'inherit' || !chosen.override) {
    return {
      ok: true,
      role: input.role,
      sourceLayer: 'inherit',
      omitOverrideParams: true,
      crossProviderTransfer: false,
      effective: { ...input.parentRoute },
      spawnAgentOptions: {},
    }
  }

  const ov = chosen.override
  const hasProvider = typeof ov.provider === 'string' && ov.provider.trim().length > 0
  const hasModel = typeof ov.model === 'string' && ov.model.trim().length > 0
  const hasEffort = typeof ov.reasoningEffort === 'string' && ov.reasoningEffort.trim().length > 0

  if (hasProvider !== hasModel) {
    return {
      ok: false,
      role: input.role,
      code: 'INCOMPLETE_MODEL_OVERRIDE',
      message: `Role '${input.role}' override must supply both provider and model together.`,
      suggestedFixes: ['inherit_parent_once', 'supply_both_provider_and_model'],
    }
  }

  let effectiveProvider: string
  let effectiveModel: string
  let effectiveEffort: string | undefined

  if (!hasProvider && !hasModel && hasEffort) {
    // Effort-only override resolves parent provider/model and sends complete route + reasoningEffort.
    effectiveProvider = input.parentRoute.provider
    effectiveModel = input.parentRoute.model
    effectiveEffort = ov.reasoningEffort!.trim()
  } else {
    effectiveProvider = ov.provider!.trim()
    effectiveModel = ov.model!.trim()
    const routeChanged =
      effectiveProvider !== input.parentRoute.provider || effectiveModel !== input.parentRoute.model
    if (hasEffort) {
      effectiveEffort = ov.reasoningEffort!.trim()
    } else if (!routeChanged) {
      // Same provider/model without explicit effort: clear or adopt model default (do not force incompatible effort).
      effectiveEffort = undefined
    } else {
      // Switched model without explicit effort: clear inherited effort so target model uses its default.
      effectiveEffort = undefined
    }
  }

  // Enforce session route allowlist
  const allowedRoutes = input.sessionPolicy?.allowedRoutes
  const routePermitted = allowedRoutes
    ? allowedRoutes.some((r) => r.provider === effectiveProvider && r.model === effectiveModel)
    : effectiveProvider === input.parentRoute.provider && effectiveModel === input.parentRoute.model

  if (!routePermitted) {
    return {
      ok: false,
      role: input.role,
      code: 'ROUTE_NOT_ALLOWED_FOR_SESSION',
      message: `Route '${effectiveProvider}/${effectiveModel}' for role '${input.role}' is not authorized in this session.`,
      suggestedFixes: ['inherit_parent_once', 'select_session_authorized_route'],
    }
  }

  // Check catalog availability, credentials, and supported reasoningEffort when catalog is supplied
  if (input.catalog) {
    const entry = input.catalog.find(
      (c) => c.provider === effectiveProvider && c.model === effectiveModel,
    )
    if (!entry) {
      return {
        ok: false,
        role: input.role,
        code: 'MODEL_NOT_IN_CATALOG',
        message: `Model '${effectiveProvider}/${effectiveModel}' for role '${input.role}' was not found in host catalog.`,
        suggestedFixes: ['inherit_parent_once', 'choose_available_model'],
      }
    }
    if (!entry.hasCredential) {
      return {
        ok: false,
        role: input.role,
        code: 'MISSING_CREDENTIAL',
        message: `Provider '${effectiveProvider}' for role '${input.role}' has no configured credential.`,
        suggestedFixes: ['inherit_parent_once', 'configure_provider_credential'],
      }
    }
    if (effectiveEffort !== undefined && entry.supportedEfforts) {
      if (!entry.supportedEfforts.includes(effectiveEffort)) {
        return {
          ok: false,
          role: input.role,
          code: 'UNSUPPORTED_REASONING_EFFORT',
          message: `Model '${effectiveProvider}/${effectiveModel}' does not support reasoningEffort '${effectiveEffort}'.`,
          suggestedFixes: ['inherit_parent_once', 'omit_reasoning_effort_for_default'],
        }
      }
    }
  }

  const effective: ModelRoute = {
    provider: effectiveProvider,
    model: effectiveModel,
    ...(effectiveEffort !== undefined ? { reasoningEffort: effectiveEffort } : {}),
  }

  return {
    ok: true,
    role: input.role,
    sourceLayer: chosen.layer,
    omitOverrideParams: false,
    crossProviderTransfer: effectiveProvider !== input.parentRoute.provider,
    effective,
    spawnAgentOptions: effective,
  }
}
