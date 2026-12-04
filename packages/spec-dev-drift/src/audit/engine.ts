import type { CaseRecord, PrecedentRecord } from '../cases/service.ts'

export type AuditFindingKind = 'MODEL_DRIFT' | 'DOC_LAG' | 'CASE_READY' | 'AMBIGUOUS'

export type HotfixAuditOutcome =
  | {
      readonly kind: 'EXEMPT_BY_PRECEDENT'
      readonly nextRole: 'none'
      readonly precedentId: string
      readonly clause: string
      readonly anchors: readonly string[]
      readonly summary: string
    }
  | {
      readonly kind: 'DOC_LAG'
      readonly nextRole: 'spec'
      readonly authorizationId: string
      readonly clause: string
      readonly anchors: readonly string[]
      readonly summary: string
      readonly followUpChecks: readonly string[]
    }
  | {
      readonly kind: 'AMBIGUOUS'
      readonly nextRole: 'maintainer'
      readonly authorizationId: string | null
      readonly clause: string
      readonly anchors: readonly string[]
      readonly missingDecisions: readonly string[]
      readonly summary: string
    }
  | {
      readonly kind: 'MODEL_DRIFT'
      readonly nextRole: 'dev'
      readonly authorizationId: string | null
      readonly clause: string
      readonly anchors: readonly string[]
      readonly summary: string
    }

export interface HotfixChangeRecord {
  readonly project: string
  readonly worktree: string
  readonly baseline: string
  readonly target: string
  readonly observedAt: string
  readonly actor?: string
  readonly subject?: string
  readonly path: string
  readonly clause: string
}

export interface AuthorizationEvidence {
  readonly id: string
  readonly sourceType: string
  readonly fixtureVerified?: boolean
  readonly observedAt: string
  readonly role: string
  readonly decision: string
  readonly scope: string
  readonly validFrom?: string
  readonly validUntil?: string | null
  readonly revoked?: boolean
  readonly additionalEvidence?: string
  readonly recordCheck?: string
}

export interface AuditSubmission {
  readonly auditId: string
  readonly kind: AuditFindingKind
  readonly clause: string
  readonly anchors: readonly string[]
  readonly summary: string
  readonly caseIds?: readonly string[]
  readonly commonConstraint?: string
  readonly nextRole: 'spec' | 'dev' | 'maintainer'
}

export function evaluateHotfixAudit(input: {
  readonly change: HotfixChangeRecord
  readonly authorization: AuthorizationEvidence | null
  readonly activePrecedents: readonly PrecedentRecord[]
  readonly targetObject?: string
  readonly operation?: string
  readonly observedAt?: string
}): HotfixAuditOutcome {
  // Actor identity and [hotfix] labels are clues only; never decide product intent by themselves.
  const effectiveTime = Date.parse(input.observedAt ?? input.change.observedAt)
  const anchors = [`${input.change.path}#${input.change.clause}`]

  // 1. Check whether an active, non-revoked, non-exhausted scoped precedent covers this exact call at effectiveTime.
  if (input.targetObject && input.operation && !Number.isNaN(effectiveTime)) {
    const matched = input.activePrecedents.find((p) => {
      if (p.revoked || p.usedCount >= p.maxUses) return false
      if (p.targetObject !== input.targetObject || p.allowedOperation !== input.operation) return false
      const fromMs = Date.parse(p.validFrom)
      const untilMs = Date.parse(p.validUntil)
      return effectiveTime >= fromMs && effectiveTime <= untilMs
    })
    if (matched) {
      return {
        kind: 'EXEMPT_BY_PRECEDENT',
        nextRole: 'none',
        precedentId: matched.precedentId,
        clause: input.change.clause,
        anchors,
        summary: `Covered by active scoped precedent ${matched.precedentId} (${matched.targetObject}/${matched.allowedOperation}).`,
      }
    }
  }

  const auth = input.authorization
  if (!auth) {
    return {
      kind: 'AMBIGUOUS',
      nextRole: 'maintainer',
      authorizationId: null,
      clause: input.change.clause,
      anchors,
      missingDecisions: ['No authorization evidence supplied for observed change.'],
      summary: 'Missing authorization record; maintainer ruling required.',
    }
  }

  // 2. Check explicit rejection / retention of existing clause.
  const retainsCurrentClause =
    /保留.*预览|没有批准.*跳过预览|retain.*preview|not approved/i.test(auth.decision) ||
    auth.revoked === true

  if (retainsCurrentClause && auth.recordCheck !== undefined) {
    return {
      kind: 'MODEL_DRIFT',
      nextRole: 'dev',
      authorizationId: auth.id,
      clause: input.change.clause,
      anchors,
      summary: `Implementation deviates from active clause ${input.change.clause}; authorization ${auth.id} explicitly retains preview requirement.`,
    }
  }

  // 3. Check ambiguous / temporary / undecided emergency authorization.
  const hasExplicitAmbiguity =
    auth.validFrom === undefined ||
    auth.validUntil === undefined ||
    /后续再议|未说明是否允许|应急恢复/i.test(`${auth.decision} ${auth.scope}`)

  if (hasExplicitAmbiguity) {
    return {
      kind: 'AMBIGUOUS',
      nextRole: 'maintainer',
      authorizationId: auth.id,
      clause: input.change.clause,
      anchors,
      missingDecisions: [
        'Whether skipping preview is authorized beyond emergency recovery',
        'Applicable user/report scope and expiration window',
      ],
      summary: `Authorization ${auth.id} is temporary or incomplete; escalate to maintainer.`,
    }
  }

  // 4. Verify long-term product decision window covers observed time and changes target behavior.
  const fromMs = Date.parse(auth.validFrom!)
  const untilMs = auth.validUntil === null ? Number.POSITIVE_INFINITY : Date.parse(auth.validUntil!)
  const inWindow = !Number.isNaN(effectiveTime) && effectiveTime >= fromMs && effectiveTime <= untilMs
  const approvesNewBehavior = /取消.*预览|直接下载|skip.*preview/i.test(auth.decision)

  if (inWindow && !auth.revoked && approvesNewBehavior) {
    return {
      kind: 'DOC_LAG',
      nextRole: 'spec',
      authorizationId: auth.id,
      clause: input.change.clause,
      anchors,
      summary: `Verified long-term decision ${auth.id} covers new behavior while ${input.change.clause} specification still requires the old behavior.`,
      followUpChecks: [
        'After Spec proposal approval and applyApproved, run independent Drift re-audit on updated spec.',
        'Flag baseline unit tests still asserting old preview behavior for Dev alignment.',
      ],
    }
  }

  return {
    kind: 'MODEL_DRIFT',
    nextRole: 'dev',
    authorizationId: auth.id,
    clause: input.change.clause,
    anchors,
    summary: `Implementation violates ${input.change.clause} without an effective superseding product decision.`,
  }
}

export type CaseReadinessOutcome =
  | {
      readonly kind: 'CASE_READY'
      readonly nextRole: 'spec'
      readonly caseIds: readonly string[]
      readonly sourceKeys: readonly string[]
      readonly commonConstraint: string
      readonly autoGraduated: false
    }
  | {
      readonly kind: 'INSUFFICIENT_EVIDENCE'
      readonly reason: string
      readonly distinctSourceCount: number
      readonly autoGraduated: false
    }

export function evaluateCaseReadiness(input: {
  readonly cases: readonly CaseRecord[]
  readonly commonConstraint: string
}): CaseReadinessOutcome {
  const constraint = input.commonConstraint.trim()
  if (!constraint) {
    return {
      kind: 'INSUFFICIENT_EVIDENCE',
      reason: 'A concrete commonConstraint is required before proposing CASE_READY.',
      distinctSourceCount: 0,
      autoGraduated: false,
    }
  }

  const dedupedBySource = new Map<string, CaseRecord>()
  for (const c of input.cases) {
    if (c.status !== 'OBSERVING') continue
    if (!dedupedBySource.has(c.sourceKey)) {
      dedupedBySource.set(c.sourceKey, c)
    }
  }

  if (dedupedBySource.size < 2) {
    return {
      kind: 'INSUFFICIENT_EVIDENCE',
      reason: `At least 2 independent OBSERVING cases with distinct sources are required (found ${dedupedBySource.size}).`,
      distinctSourceCount: dedupedBySource.size,
      autoGraduated: false,
    }
  }

  const uniqueCases = [...dedupedBySource.values()]
  return {
    kind: 'CASE_READY',
    nextRole: 'spec',
    caseIds: uniqueCases.map((c) => c.caseId),
    sourceKeys: uniqueCases.map((c) => c.sourceKey),
    commonConstraint: constraint,
    autoGraduated: false,
  }
}
