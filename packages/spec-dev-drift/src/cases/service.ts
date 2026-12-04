import { computePathId } from '../core/digest.ts'
import type { StateDatabase } from '../storage/db.ts'

export type CaseStatus = 'OBSERVING' | 'EXEMPT' | 'GRADUATED'

export interface CaseSourceRef {
  readonly sourceEvent: string
  readonly changeId: string
  readonly sourceType: string
  readonly date?: string
}

export interface RecordCaseInput {
  readonly projectRoot: string
  readonly worktreeRoot: string
  readonly caseId: string
  readonly source: CaseSourceRef
  readonly intent: string
  readonly diffRef: string
  readonly anchors: Record<string, unknown>
  readonly scope: Record<string, unknown>
}

export interface CaseRecord {
  readonly caseId: string
  readonly projectId: string
  readonly worktreeId: string
  readonly sourceKey: string
  readonly source: CaseSourceRef
  readonly intent: string
  readonly diffRef: string
  readonly anchors: Record<string, unknown>
  readonly scope: Record<string, unknown>
  readonly status: CaseStatus
  readonly graduatedProposalId: string | null
  readonly graduatedRevisionId: string | null
  readonly graduatedRevision: number | null
  readonly graduatedDigest: string | null
  readonly graduatedDecisionId: string | null
  readonly graduatedClauseRef: string | null
}

export interface RegisterPrecedentInput {
  readonly projectRoot: string
  readonly precedentId: string
  readonly caseIds: readonly string[]
  readonly rulingText: string
  readonly decisionSource: Record<string, unknown>
  readonly targetObject: string
  readonly allowedOperation: string
  readonly validFrom: string
  readonly validUntil: string
  readonly maxUses: number
  readonly usedCount?: number
  readonly revoked?: boolean
  readonly revisionId?: string
  readonly reviewDigest?: string
}

export interface PrecedentQuery {
  readonly projectRoot: string
  readonly targetObject: string
  readonly operation: string
  readonly at: string
  readonly priorUses?: number
}

export interface PrecedentRecord {
  readonly precedentId: string
  readonly projectId: string
  readonly caseIds: readonly string[]
  readonly rulingText: string
  readonly decisionSource: Record<string, unknown>
  readonly targetObject: string
  readonly allowedOperation: string
  readonly validFrom: string
  readonly validUntil: string
  readonly maxUses: number
  readonly usedCount: number
  readonly revoked: boolean
  readonly revisionId: string | null
  readonly reviewDigest: string | null
}

export class CaseService {
  private readonly storage: StateDatabase

  constructor(storage: StateDatabase) {
    this.storage = storage
  }

  recordCase(input: RecordCaseInput): { readonly deduplicated: boolean; readonly caseRecord: CaseRecord } {
    const projectId = computePathId(input.projectRoot)
    const worktreeId = computePathId(input.worktreeRoot)
    const sourceKey = `${input.source.sourceEvent}::${input.source.changeId}`
    const now = new Date().toISOString()

    return this.storage.inTransaction(() => {
      const existing = this.storage.db
        .prepare('SELECT case_id FROM cases WHERE project_id = ? AND source_key = ?')
        .get(projectId, sourceKey) as { case_id: string } | undefined

      if (existing) {
        this.storage.db
          .prepare(
            `INSERT INTO case_events (case_id, event_type, detail_json, created_at)
             VALUES (?, 'DUPLICATE_IMPORT_IGNORED', ?, ?)`,
          )
          .run(existing.case_id, JSON.stringify({ sourceKey, incomingCaseId: input.caseId }), now)
        return {
          deduplicated: true,
          caseRecord: this.getCaseById(projectId, existing.case_id)!,
        }
      }

      this.storage.db
        .prepare(
          `INSERT INTO cases (
            case_id, project_id, worktree_id, source_key, source_json, intent, diff_ref,
            anchors_json, scope_json, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OBSERVING', ?, ?)`,
        )
        .run(
          input.caseId,
          projectId,
          worktreeId,
          sourceKey,
          JSON.stringify(input.source),
          input.intent,
          input.diffRef,
          JSON.stringify(input.anchors),
          JSON.stringify(input.scope),
          now,
          now,
        )

      this.storage.db
        .prepare(
          `INSERT INTO case_events (case_id, event_type, detail_json, created_at)
           VALUES (?, 'OBSERVING', ?, ?)`,
        )
        .run(input.caseId, JSON.stringify({ sourceKey }), now)

      return {
        deduplicated: false,
        caseRecord: this.getCaseById(projectId, input.caseId)!,
      }
    })
  }

  findCases(query: {
    readonly projectRoot: string
    readonly status?: CaseStatus
    readonly clauseRef?: string
  }): CaseRecord[] {
    const projectId = computePathId(query.projectRoot)
    const rows = this.storage.db
      .prepare('SELECT * FROM cases WHERE project_id = ? ORDER BY created_at ASC')
      .all(projectId) as Array<Record<string, unknown>>

    return rows
      .map(mapCaseRow)
      .filter((c) => {
        if (query.status && c.status !== query.status) return false
        if (query.clauseRef && c.graduatedClauseRef !== query.clauseRef && c.anchors.clause !== query.clauseRef) {
          return false
        }
        return true
      })
  }

  findCasesByGraduatedClause(projectRoot: string, clauseRef: string): CaseRecord[] {
    const projectId = computePathId(projectRoot)
    const rows = this.storage.db
      .prepare(
        `SELECT * FROM cases
         WHERE project_id = ? AND status = 'GRADUATED' AND graduated_clause_ref = ?
         ORDER BY created_at ASC`,
      )
      .all(projectId, clauseRef) as Array<Record<string, unknown>>
    return rows.map(mapCaseRow)
  }

  registerPrecedent(input: RegisterPrecedentInput): PrecedentRecord {
    const projectId = computePathId(input.projectRoot)
    const now = new Date().toISOString()

    this.storage.inTransaction(() => {
      this.storage.db
        .prepare(
          `INSERT INTO precedents (
            precedent_id, project_id, case_ids_json, ruling_text, decision_source_json,
            target_object, allowed_operation, valid_from, valid_until, max_uses,
            used_count, revoked, revision_id, review_digest, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.precedentId,
          projectId,
          JSON.stringify(input.caseIds),
          input.rulingText,
          JSON.stringify(input.decisionSource),
          input.targetObject,
          input.allowedOperation,
          input.validFrom,
          input.validUntil,
          input.maxUses,
          input.usedCount ?? 0,
          input.revoked ? 1 : 0,
          input.revisionId ?? null,
          input.reviewDigest ?? null,
          now,
          now,
        )

      for (const caseId of input.caseIds) {
        this.storage.db
          .prepare(`UPDATE cases SET status = 'EXEMPT', updated_at = ? WHERE project_id = ? AND case_id = ?`)
          .run(now, projectId, caseId)
        this.storage.db
          .prepare(
            `INSERT INTO case_events (case_id, event_type, detail_json, created_at)
             VALUES (?, 'EXEMPT', ?, ?)`,
          )
          .run(caseId, JSON.stringify({ precedentId: input.precedentId }), now)
      }
    })

    return this.getPrecedentById(projectId, input.precedentId)!
  }

  findPrecedents(query: PrecedentQuery): PrecedentRecord[] {
    const projectId = computePathId(query.projectRoot)
    const rows = this.storage.db
      .prepare('SELECT * FROM precedents WHERE project_id = ? ORDER BY created_at ASC')
      .all(projectId) as Array<Record<string, unknown>>

    const queryTime = Date.parse(query.at)
    if (Number.isNaN(queryTime)) {
      throw new Error(`Invalid timestamp in precedent query: ${query.at}`)
    }

    return rows
      .map(mapPrecedentRow)
      .filter((p) => {
        if (p.revoked) return false
        if (p.targetObject !== query.targetObject) return false
        if (p.allowedOperation !== query.operation) return false
        const fromMs = Date.parse(p.validFrom)
        const untilMs = Date.parse(p.validUntil)
        if (queryTime < fromMs || queryTime > untilMs) return false
        const effectiveUses = query.priorUses !== undefined ? query.priorUses : p.usedCount
        if (effectiveUses >= p.maxUses) return false
        return true
      })
  }

  recordPrecedentUse(
    projectRoot: string,
    precedentId: string,
  ):
    | { readonly ok: true; readonly precedent: PrecedentRecord }
    | { readonly ok: false; readonly kind: 'not_found' | 'revoked' | 'exhausted'; readonly message: string } {
    const projectId = computePathId(projectRoot)
    const now = new Date().toISOString()

    return this.storage.inTransaction(() => {
      const existing = this.getPrecedentById(projectId, precedentId)
      if (!existing) {
        return { ok: false, kind: 'not_found', message: `Precedent ${precedentId} not found.` }
      }
      if (existing.revoked) {
        return { ok: false, kind: 'revoked', message: `Precedent ${precedentId} has been revoked.` }
      }
      if (existing.usedCount >= existing.maxUses) {
        return {
          ok: false,
          kind: 'exhausted',
          message: `Precedent ${precedentId} has reached maxUses (${existing.maxUses}).`,
        }
      }

      const updated = this.storage.db
        .prepare(
          `UPDATE precedents SET used_count = used_count + 1, updated_at = ?
           WHERE project_id = ? AND precedent_id = ? AND revoked = 0 AND used_count < max_uses`,
        )
        .run(now, projectId, precedentId)

      if (updated.changes !== 1) {
        return { ok: false, kind: 'exhausted', message: `Precedent ${precedentId} could not be consumed.` }
      }

      return { ok: true, precedent: this.getPrecedentById(projectId, precedentId)! }
    })
  }

  revokePrecedent(
    projectRoot: string,
    precedentId: string,
  ): { readonly ok: true; readonly precedent: PrecedentRecord } | { readonly ok: false; readonly kind: 'not_found'; readonly message: string } {
    const projectId = computePathId(projectRoot)
    const now = new Date().toISOString()

    return this.storage.inTransaction(() => {
      const updated = this.storage.db
        .prepare(
          `UPDATE precedents SET revoked = 1, updated_at = ?
           WHERE project_id = ? AND precedent_id = ?`,
        )
        .run(now, projectId, precedentId)

      if (updated.changes !== 1) {
        return { ok: false, kind: 'not_found', message: `Precedent ${precedentId} not found.` }
      }

      return { ok: true, precedent: this.getPrecedentById(projectId, precedentId)! }
    })
  }

  markGraduated(args: {
    readonly projectRoot: string
    readonly caseIds: readonly string[]
    readonly proposalId: string
    readonly revision: number
    readonly clauseRef: string
  }): { readonly ok: true; readonly graduatedCases: CaseRecord[] } | { readonly ok: false; readonly message: string } {
    const projectId = computePathId(args.projectRoot)
    const now = new Date().toISOString()

    return this.storage.inTransaction(() => {
      const rev = this.storage.db
        .prepare(
          `SELECT r.revision_id, r.state, r.review_digest, d.decision_id
           FROM revisions r
           LEFT JOIN decisions d ON d.revision_id = r.revision_id
           WHERE r.project_id = ? AND r.proposal_id = ? AND r.revision = ?`,
        )
        .get(projectId, args.proposalId, args.revision) as
        | {
            revision_id: string
            state: string
            review_digest: string
            decision_id: string | null
          }
        | undefined

      if (!rev) {
        return { ok: false, message: `Revision ${args.proposalId}@${args.revision} not found.` }
      }
      if (rev.state !== 'applied' || !rev.decision_id) {
        return {
          ok: false,
          message: `Cannot mark cases GRADUATED until revision is applied (current state: ${rev.state}).`,
        }
      }

      const graduated: CaseRecord[] = []
      for (const caseId of args.caseIds) {
        const updated = this.storage.db
          .prepare(
            `UPDATE cases SET
              status = 'GRADUATED',
              graduated_proposal_id = ?,
              graduated_revision_id = ?,
              graduated_revision = ?,
              graduated_digest = ?,
              graduated_decision_id = ?,
              graduated_clause_ref = ?,
              updated_at = ?
             WHERE project_id = ? AND case_id = ?`,
          )
          .run(
            args.proposalId,
            rev.revision_id,
            args.revision,
            rev.review_digest,
            rev.decision_id,
            args.clauseRef,
            now,
            projectId,
            caseId,
          )

        if (updated.changes !== 1) {
          throw new Error(`Case ${caseId} not found in project when marking GRADUATED.`)
        }

        this.storage.db
          .prepare(
            `INSERT INTO case_events (case_id, event_type, detail_json, created_at)
             VALUES (?, 'GRADUATED', ?, ?)`,
          )
          .run(
            caseId,
            JSON.stringify({
              proposalId: args.proposalId,
              revisionId: rev.revision_id,
              revision: args.revision,
              reviewDigest: rev.review_digest,
              decisionId: rev.decision_id,
              clauseRef: args.clauseRef,
            }),
            now,
          )

        graduated.push(this.getCaseById(projectId, caseId)!)
      }

      return { ok: true, graduatedCases: graduated }
    })
  }

  private getCaseById(projectId: string, caseId: string): CaseRecord | null {
    const row = this.storage.db
      .prepare('SELECT * FROM cases WHERE project_id = ? AND case_id = ?')
      .get(projectId, caseId) as Record<string, unknown> | undefined
    return row ? mapCaseRow(row) : null
  }

  private getPrecedentById(projectId: string, precedentId: string): PrecedentRecord | null {
    const row = this.storage.db
      .prepare('SELECT * FROM precedents WHERE project_id = ? AND precedent_id = ?')
      .get(projectId, precedentId) as Record<string, unknown> | undefined
    return row ? mapPrecedentRow(row) : null
  }
}

function mapCaseRow(row: Record<string, unknown>): CaseRecord {
  return {
    caseId: String(row.case_id),
    projectId: String(row.project_id),
    worktreeId: String(row.worktree_id),
    sourceKey: String(row.source_key),
    source: JSON.parse(String(row.source_json)) as CaseSourceRef,
    intent: String(row.intent),
    diffRef: String(row.diff_ref),
    anchors: JSON.parse(String(row.anchors_json)) as Record<string, unknown>,
    scope: JSON.parse(String(row.scope_json)) as Record<string, unknown>,
    status: String(row.status) as CaseStatus,
    graduatedProposalId: row.graduated_proposal_id ? String(row.graduated_proposal_id) : null,
    graduatedRevisionId: row.graduated_revision_id ? String(row.graduated_revision_id) : null,
    graduatedRevision: row.graduated_revision !== null && row.graduated_revision !== undefined ? Number(row.graduated_revision) : null,
    graduatedDigest: row.graduated_digest ? String(row.graduated_digest) : null,
    graduatedDecisionId: row.graduated_decision_id ? String(row.graduated_decision_id) : null,
    graduatedClauseRef: row.graduated_clause_ref ? String(row.graduated_clause_ref) : null,
  }
}

function mapPrecedentRow(row: Record<string, unknown>): PrecedentRecord {
  return {
    precedentId: String(row.precedent_id),
    projectId: String(row.project_id),
    caseIds: JSON.parse(String(row.case_ids_json)) as string[],
    rulingText: String(row.ruling_text),
    decisionSource: JSON.parse(String(row.decision_source_json)) as Record<string, unknown>,
    targetObject: String(row.target_object),
    allowedOperation: String(row.allowed_operation),
    validFrom: String(row.valid_from),
    validUntil: String(row.valid_until),
    maxUses: Number(row.max_uses),
    usedCount: Number(row.used_count),
    revoked: Number(row.revoked) === 1,
    revisionId: row.revision_id ? String(row.revision_id) : null,
    reviewDigest: row.review_digest ? String(row.review_digest) : null,
  }
}
