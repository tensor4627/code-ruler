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

export type AuthorizationEffect =
  | 'approve_new_behavior'
  | 'retain_existing_clause'
  | 'temporary_emergency'
  | 'undecided'

export interface AuthorizationEvidence {
  readonly id: string
  readonly sourceType: string
  readonly fixtureVerified?: boolean
  readonly observedAt: string
  readonly role: string
  readonly decision: string
  readonly scope: string
  readonly effect?: AuthorizationEffect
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

const RETENTION_RE = /保留.*(?:预览|原规则|现有条款)|没有批准|未批准|不得跳过|retain.*(?:preview|clause|rule)|not approved|reject.*change|keep existing/i
const EMERGENCY_OR_DEFERRED_RE = /后续再议|未说明是否允许|应急恢复|临时|暂行|pending decision|temporary|emergency|undecided|defer/i
const APPROVAL_RE = /取消.*预览|直接下载|skip.*preview|批准|同意变更|正式变更|正式取消|允许跳过|新规则|approve|adopt|supersede|allow/i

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
      if (Number.isNaN(fromMs) || Number.isNaN(untilMs)) return false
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

  if (auth.fixtureVerified === false) {
    return {
      kind: 'AMBIGUOUS',
      nextRole: 'maintainer',
      authorizationId: auth.id,
      clause: input.change.clause,
      anchors,
      missingDecisions: ['Unverified authorization fixture cannot establish product intent.'],
      summary: `Authorization ${auth.id} is unverified; maintainer confirmation required.`,
    }
  }

  // 2. Check explicit rejection / revocation / retention of existing clause.
  const retainsCurrentClause =
    auth.revoked === true ||
    auth.effect === 'retain_existing_clause' ||
    RETENTION_RE.test(auth.decision)

  if (retainsCurrentClause) {
    return {
      kind: 'MODEL_DRIFT',
      nextRole: 'dev',
      authorizationId: auth.id,
      clause: input.change.clause,
      anchors,
      summary: `Implementation deviates from active clause ${input.change.clause}; authorization ${auth.id} explicitly retains or restores existing contract.`,
    }
  }

  // 3. Check ambiguous / temporary / undecided / unparseable-window authorization.
  const fromMs = auth.validFrom !== undefined ? Date.parse(auth.validFrom) : Number.NaN
  const untilMs =
    auth.validUntil === undefined
      ? Number.NaN
      : auth.validUntil === null
        ? Number.POSITIVE_INFINITY
        : Date.parse(auth.validUntil)

  const hasExplicitAmbiguity =
    auth.effect === 'temporary_emergency' ||
    auth.effect === 'undecided' ||
    auth.validFrom === undefined ||
    auth.validUntil === undefined ||
    Number.isNaN(fromMs) ||
    Number.isNaN(untilMs) ||
    Number.isNaN(effectiveTime) ||
    EMERGENCY_OR_DEFERRED_RE.test(`${auth.decision} ${auth.scope}`)

  if (hasExplicitAmbiguity) {
    return {
      kind: 'AMBIGUOUS',
      nextRole: 'maintainer',
      authorizationId: auth.id,
      clause: input.change.clause,
      anchors,
      missingDecisions: [
        'Whether observed behavior is authorized beyond temporary/unscoped context',
        'Applicable scope and valid time window',
      ],
      summary: `Authorization ${auth.id} is temporary, incomplete, or has an unverified window; escalate to maintainer.`,
    }
  }

  // 4. Verify long-term product decision window covers observed time and approves new behavior.
  const inWindow = effectiveTime >= fromMs && effectiveTime <= untilMs
  const approvesNewBehavior =
    auth.effect === 'approve_new_behavior' || APPROVAL_RE.test(auth.decision)

  if (inWindow && approvesNewBehavior) {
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

  let expectedProjectId: string | null = null
  const dedupedBySource = new Map<string, CaseRecord>()
  for (const c of input.cases) {
    if (c.status !== 'OBSERVING') continue
    if (!c.sourceKey || !c.sourceKey.trim()) continue
    if (expectedProjectId === null) {
      expectedProjectId = c.projectId
    } else if (c.projectId !== expectedProjectId) {
      return {
        kind: 'INSUFFICIENT_EVIDENCE',
        reason: 'Cases passed to evaluateCaseReadiness span multiple projects; supply cases from one project only.',
        distinctSourceCount: 0,
        autoGraduated: false,
      }
    }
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
