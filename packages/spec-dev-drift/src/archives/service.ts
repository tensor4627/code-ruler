import { randomUUID } from 'node:crypto'
import { lstatSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  CaseService,
  type CaseRecord,
  type PrecedentRecord,
} from '../cases/service.ts'
import {
  loadProjectConfig,
  PROJECT_CONFIG_REL_PATH,
  saveProjectConfig,
  type ProjectConfig,
} from '../config/project-config.ts'
import { computePathId, resolveBindingIds, type FileChangeOp } from '../core/digest.ts'
import { ApplyService } from '../proposals/apply.ts'
import { ProposalService, type ReviewView } from '../proposals/service.ts'
import {
  captureWorktreeSnapshot,
  normalizeWorktreeRelativePath,
  validateUtf8TextBytes,
} from '../proposals/snapshot.ts'
import type { RevisionState, StateDatabase } from '../storage/db.ts'

export type ArchiveCategory = 'software_spec' | 'dev_spec' | 'precedent_doc' | 'governance_doc'

export interface ArchiveOutlineItem {
  readonly heading: string
  readonly level: number
  readonly line: number
  readonly clauseId: string | null
}

export interface ArchiveRevisionHistoryItem {
  readonly proposalId: string
  readonly revision: number
  readonly title: string
  readonly state: RevisionState
  readonly shortCode: string
  readonly rationale: string
  readonly evidenceVersion: string
  readonly op: FileChangeOp
  readonly decision: string | null
  readonly decidedAt: string | null
  readonly decisionSource: Record<string, unknown> | null
  readonly applyStatus: string | null
  readonly createdAt: string
}

export interface ArchiveCaseTimelineItem {
  readonly eventType: string
  readonly detail: Record<string, unknown>
  readonly createdAt: string
}

export interface ArchiveCaseEntry extends CaseRecord {
  readonly timeline: readonly ArchiveCaseTimelineItem[]
}

export interface ArchiveDocumentSummary {
  readonly path: string
  readonly category: ArchiveCategory
  readonly title: string
  readonly description: string
  readonly exists: boolean
  readonly protected: boolean
  readonly inSpecFiles: boolean
  readonly trackedByProposals: boolean
  readonly sha256: string | null
  readonly lineCount: number
  readonly byteSize: number
  readonly pendingProposalId: string | null
  readonly revisionCount: number
  readonly linkedCaseCount: number
  readonly linkedPrecedentCount: number
  readonly updatedAt: string | null
}

export interface ArchiveDocumentDetail extends ArchiveDocumentSummary {
  readonly content: string | null
  readonly outline: readonly ArchiveOutlineItem[]
  readonly history: readonly ArchiveRevisionHistoryItem[]
  readonly linkedCases: readonly ArchiveCaseEntry[]
  readonly linkedPrecedents: readonly PrecedentRecord[]
}

export interface KnownProjectSummary {
  readonly projectId: string
  readonly projectRoot: string
  readonly worktreeRoot: string
  readonly projectName: string
  readonly proposalCount: number
  readonly lastUpdatedAt: string
}

export interface ArchiveOverviewResult {
  readonly configured: boolean
  readonly configPath: string
  readonly projectConfig: ProjectConfig
  readonly documents: readonly ArchiveDocumentSummary[]
  readonly precedents: readonly PrecedentRecord[]
  readonly cases: readonly ArchiveCaseEntry[]
}

const VALID_CATEGORIES = new Set<ArchiveCategory>([
  'software_spec',
  'dev_spec',
  'precedent_doc',
  'governance_doc',
])

const ROOT_GOVERNANCE_FILES = [
  'GOVERNANCE.md',
  'SPEC.md',
  'SPECIFICATION.md',
  'DEVELOPMENT.md',
  'CONTRIBUTING.md',
  'ARCHITECTURE.md',
  'PRECEDENTS.md',
  'CASES.md',
  'README.md',
]

const DISCOVERY_DIRS = ['specs', 'docs', '.dsh']
const DOC_EXTENSIONS = new Set(['.md', '.txt', '.json', '.yaml', '.yml'])
const MAX_DISCOVERED_FILES = 150
const MAX_DOC_BYTES = 512 * 1024

const CLAUSE_TAG_RE = /(?:\b(?:REQ|DEV|SPEC|PREC|CASE|RULE)-\d+(?:\.\d+)*\b|§\s*\d+(?:\.\d+)*)/i

export function classifyArchivePath(relPath: string): ArchiveCategory {
  const lower = relPath.toLowerCase()
  if (/(?:precedent|case-?law|cases|ruling|判例|案例)/.test(lower)) {
    return 'precedent_doc'
  }
  if (/(?:dev|coding|style|contributing|workflow|development|开发规范|编码)/.test(lower)) {
    return 'dev_spec'
  }
  if (/(?:spec|requirement|prd|contract|architecture|design|api|软件规范|需求|设计)/.test(lower)) {
    return 'software_spec'
  }
  return 'governance_doc'
}

export function parseMarkdownOutline(text: string): ArchiveOutlineItem[] {
  const items: ArchiveOutlineItem[] = []
  const lines = text.split(/\r?\n/)
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (fenceChar === null) {
      const open = /^(`{3,}|~{3,})(.*)$/.exec(trimmed)
      if (open) {
        const ch = open[1][0] as '`' | '~'
        if (ch === '~' || !open[2].includes('`')) {
          fenceChar = ch
          fenceLen = open[1].length
          continue
        }
      }
    } else {
      const close = /^(`{3,}|~{3,})\s*$/.exec(trimmed)
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        fenceChar = null
        fenceLen = 0
      }
      continue
    }

    const m = /^(#{1,4})\s+(.+?)(?:\s+#+\s*)?$/.exec(trimmed)
    if (!m) continue
    const level = m[1].length
    const heading = m[2].trim()
    const tagMatch = CLAUSE_TAG_RE.exec(heading)
    items.push({
      heading,
      level,
      line: i + 1,
      clauseId: tagMatch ? tagMatch[0].replace(/\s+/g, '') : null,
    })
  }

  return items
}

function defaultTitleFromContentOrPath(relPath: string, content: string | null): string {
  if (content) {
    const outline = parseMarkdownOutline(content)
    const firstH1 = outline.find((o) => o.level === 1) ?? outline[0]
    if (firstH1) return firstH1.heading
  }
  return basename(relPath) || relPath
}

function projectNameFromRoot(projectRoot: string): string {
  const trimmed = projectRoot.replace(/[\\/]+$/, '')
  return basename(trimmed) || trimmed || 'workspace'
}

function hasAllowedDocExtension(name: string): boolean {
  const lower = name.toLowerCase()
  for (const ext of DOC_EXTENSIONS) {
    if (lower.endsWith(ext)) return true
  }
  return false
}

export class ArchiveService {
  private readonly storage: StateDatabase
  private readonly proposals: ProposalService
  private readonly applyService: ApplyService
  private readonly cases: CaseService

  constructor(storage: StateDatabase) {
    this.storage = storage
    this.proposals = new ProposalService(storage)
    this.applyService = new ApplyService(storage)
    this.cases = new CaseService(storage)
  }

  listKnownProjects(): KnownProjectSummary[] {
    const byId = new Map<string, KnownProjectSummary>()

    const projRows = this.storage
      .stmt(
        `SELECT p.project_id, p.project_root, p.worktree_root, p.updated_at,
                (SELECT COUNT(*) FROM proposals pr WHERE pr.project_id = p.project_id AND pr.worktree_id = p.worktree_id) AS prop_count
         FROM projects p
         ORDER BY p.updated_at DESC`,
      )
      .all() as Array<{
      project_id: string
      project_root: string
      worktree_root: string
      updated_at: string
      prop_count: number
    }>

    for (const r of projRows) {
      byId.set(r.project_id, {
        projectId: r.project_id,
        projectRoot: r.project_root,
        worktreeRoot: r.worktree_root,
        projectName: projectNameFromRoot(r.project_root),
        proposalCount: Number(r.prop_count ?? 0),
        lastUpdatedAt: r.updated_at,
      })
    }

    const usageRows = this.storage
      .stmt(
        `SELECT project_id, project_root, MAX(created_at) AS last_at
         FROM token_usage_events
         GROUP BY project_id, project_root
         ORDER BY last_at DESC`,
      )
      .all() as Array<{ project_id: string; project_root: string; last_at: string }>

    for (const r of usageRows) {
      if (!byId.has(r.project_id)) {
        byId.set(r.project_id, {
          projectId: r.project_id,
          projectRoot: r.project_root,
          worktreeRoot: r.project_root,
          projectName: projectNameFromRoot(r.project_root),
          proposalCount: 0,
          lastUpdatedAt: r.last_at,
        })
      }
    }

    return [...byId.values()].sort((a, b) => b.lastUpdatedAt.localeCompare(a.lastUpdatedAt))
  }

  private collectCandidatePaths(
    binding: { readonly projectRoot: string; readonly worktreeRoot: string },
    projectId: string,
    worktreeId: string,
    config: ProjectConfig,
    configured: boolean,
    snapshotCache: Map<string, ReturnType<typeof captureWorktreeSnapshot>>,
  ): string[] {
    const seenLower = new Map<string, string>()
    const addPath = (raw: string): void => {
      const norm = normalizeWorktreeRelativePath(raw)
      if (!norm.ok) return
      const key = norm.relPath.toLowerCase()
      if (!seenLower.has(key)) {
        seenLower.set(key, norm.relPath)
      }
    }

    for (const p of config.specFiles) addPath(p)
    for (const p of config.approval.requiredFor) addPath(p)
    if (configured) addPath(PROJECT_CONFIG_REL_PATH)

    const revFileRows = this.storage
      .stmt(
        `SELECT DISTINCT rf.path
         FROM revision_files rf
         JOIN revisions r ON r.revision_id = rf.revision_id
         WHERE r.project_id = ? AND r.worktree_id = ?`,
      )
      .all(projectId, worktreeId) as Array<{ path: string }>
    for (const r of revFileRows) addPath(r.path)

    const metaRows = this.storage
      .stmt(`SELECT path FROM archive_documents WHERE project_id = ?`)
      .all(projectId) as Array<{ path: string }>
    for (const r of metaRows) addPath(r.path)

    // Bounded root governance files
    for (const name of ROOT_GOVERNANCE_FILES) {
      const snap = captureWorktreeSnapshot(binding.worktreeRoot, name)
      if (snap.status === 'ok' && snap.exists && snap.bytes.byteLength <= MAX_DOC_BYTES) {
        snapshotCache.set(snap.path.toLowerCase(), snap)
        addPath(snap.path)
      }
    }

    // Bounded subdirectories walk (specs/, docs/, .dsh/)
    let discovered = 0
    const walkDir = (relDir: string, depth: number): void => {
      if (depth > 3 || discovered >= MAX_DISCOVERED_FILES) return
      const absDir = join(binding.worktreeRoot, relDir)
      let entries
      try {
        const st = lstatSync(absDir)
        if (st.isSymbolicLink() || !st.isDirectory()) return
        entries = readdirSync(absDir, { withFileTypes: true })
      } catch {
        return
      }
      for (const ent of entries) {
        if (discovered >= MAX_DISCOVERED_FILES) break
        if (
          ent.name === '.git' ||
          ent.name === 'node_modules' ||
          ent.name === 'dist' ||
          ent.name === '.lab' ||
          ent.name === '.tools' ||
          ent.name === '.DS_Store' ||
          ent.name.startsWith('._')
        ) {
          continue
        }
        const childRel = `${relDir}/${ent.name}`
        if (ent.isDirectory()) {
          walkDir(childRel, depth + 1)
        } else if (ent.isFile() && hasAllowedDocExtension(ent.name)) {
          const snap = captureWorktreeSnapshot(binding.worktreeRoot, childRel)
          if (snap.status === 'ok' && snap.exists && snap.bytes.byteLength <= MAX_DOC_BYTES) {
            snapshotCache.set(snap.path.toLowerCase(), snap)
            addPath(snap.path)
            discovered += 1
          }
        }
      }
    }
    for (const dir of DISCOVERY_DIRS) {
      walkDir(dir, 1)
    }

    return [...seenLower.values()].sort((a, b) => a.localeCompare(b))
  }

  private getStoredDocMetaMap(projectId: string): Map<
    string,
    { category: ArchiveCategory; title: string; description: string; updatedAt: string }
  > {
    const rows = this.storage
      .stmt(`SELECT path, category, title, description, updated_at FROM archive_documents WHERE project_id = ?`)
      .all(projectId) as Array<{
      path: string
      category: ArchiveCategory
      title: string
      description: string
      updated_at: string
    }>
    const map = new Map<
      string,
      { category: ArchiveCategory; title: string; description: string; updatedAt: string }
    >()
    for (const r of rows) {
      map.set(r.path.toLowerCase(), {
        category: r.category,
        title: r.title,
        description: r.description,
        updatedAt: r.updated_at,
      })
    }
    return map
  }

  private listAllPrecedentsForProject(projectId: string): PrecedentRecord[] {
    const rows = this.storage
      .stmt(`SELECT * FROM precedents WHERE project_id = ? ORDER BY created_at DESC`)
      .all(projectId) as Array<Record<string, unknown>>
    return rows.map((row) => ({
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
    }))
  }

  private listCasesWithTimeline(projectRoot: string): ArchiveCaseEntry[] {
    const projectId = computePathId(projectRoot)
    const rawCases = this.cases.findCases({ projectRoot })
    if (rawCases.length === 0) return []
    const eventRows = this.storage
      .stmt(
        `SELECT case_id, event_type, detail_json, created_at
         FROM case_events WHERE project_id = ?
         ORDER BY id ASC`,
      )
      .all(projectId) as Array<{ case_id: string; event_type: string; detail_json: string; created_at: string }>
    const eventsByCase = new Map<string, ArchiveCaseTimelineItem[]>()
    for (const e of eventRows) {
      let list = eventsByCase.get(e.case_id)
      if (!list) {
        list = []
        eventsByCase.set(e.case_id, list)
      }
      list.push({
        eventType: e.event_type,
        detail: JSON.parse(e.detail_json) as Record<string, unknown>,
        createdAt: e.created_at,
      })
    }
    return rawCases.map((c) => ({
      ...c,
      timeline: eventsByCase.get(c.caseId) ?? [],
    }))
  }

  private getAllFileRevisionHistories(
    projectId: string,
    worktreeId: string,
  ): Map<string, ArchiveRevisionHistoryItem[]> {
    const rows = this.storage
      .stmt(
        `SELECT rf.path, r.proposal_id, r.revision, p.title, r.state, r.short_code, r.rationale, r.evidence_version,
                rf.op, r.created_at,
                d.decision, d.decided_at, d.source_json,
                ao.status AS apply_status
         FROM revision_files rf
         JOIN revisions r ON r.revision_id = rf.revision_id
         JOIN proposals p ON p.project_id = r.project_id AND p.worktree_id = r.worktree_id AND p.proposal_id = r.proposal_id
         LEFT JOIN decisions d ON d.revision_id = r.revision_id
         LEFT JOIN apply_operations ao ON ao.decision_id = d.decision_id
         WHERE r.project_id = ? AND r.worktree_id = ?
         ORDER BY r.created_at DESC, r.revision DESC`,
      )
      .all(projectId, worktreeId) as Array<{
      path: string
      proposal_id: string
      revision: number
      title: string
      state: RevisionState
      short_code: string
      rationale: string
      evidence_version: string
      op: FileChangeOp
      created_at: string
      decision: string | null
      decided_at: string | null
      source_json: string | null
      apply_status: string | null
    }>
    const map = new Map<string, ArchiveRevisionHistoryItem[]>()
    for (const r of rows) {
      let list = map.get(r.path)
      if (!list) {
        list = []
        map.set(r.path, list)
      }
      list.push({
        proposalId: r.proposal_id,
        revision: r.revision,
        title: r.title,
        state: r.state,
        shortCode: r.short_code,
        rationale: r.rationale,
        evidenceVersion: r.evidence_version,
        op: r.op,
        decision: r.decision,
        decidedAt: r.decided_at,
        decisionSource: r.source_json ? (JSON.parse(r.source_json) as Record<string, unknown>) : null,
        applyStatus: r.apply_status,
        createdAt: r.created_at,
      })
    }
    return map
  }

  private getFileRevisionHistory(
    projectId: string,
    worktreeId: string,
    relPath: string,
  ): ArchiveRevisionHistoryItem[] {
    const rows = this.storage
      .stmt(
        `SELECT r.proposal_id, r.revision, p.title, r.state, r.short_code, r.rationale, r.evidence_version,
                rf.op, r.created_at,
                d.decision, d.decided_at, d.source_json,
                ao.status AS apply_status
         FROM revision_files rf
         JOIN revisions r ON r.revision_id = rf.revision_id
         JOIN proposals p ON p.project_id = r.project_id AND p.worktree_id = r.worktree_id AND p.proposal_id = r.proposal_id
         LEFT JOIN decisions d ON d.revision_id = r.revision_id
         LEFT JOIN apply_operations ao ON ao.decision_id = d.decision_id
         WHERE r.project_id = ? AND r.worktree_id = ? AND rf.path = ?
         ORDER BY r.created_at DESC, r.revision DESC`,
      )
      .all(projectId, worktreeId, relPath) as Array<{
      proposal_id: string
      revision: number
      title: string
      state: RevisionState
      short_code: string
      rationale: string
      evidence_version: string
      op: FileChangeOp
      created_at: string
      decision: string | null
      decided_at: string | null
      source_json: string | null
      apply_status: string | null
    }>

    return rows.map((r) => ({
      proposalId: r.proposal_id,
      revision: r.revision,
      title: r.title,
      state: r.state,
      shortCode: r.short_code,
      rationale: r.rationale,
      evidenceVersion: r.evidence_version,
      op: r.op,
      decision: r.decision,
      decidedAt: r.decided_at,
      decisionSource: r.source_json ? (JSON.parse(r.source_json) as Record<string, unknown>) : null,
      applyStatus: r.apply_status,
      createdAt: r.created_at,
    }))
  }

  listArchives(binding: { readonly projectRoot: string; readonly worktreeRoot: string }): ArchiveOverviewResult {
    const { projectId, worktreeId } = resolveBindingIds(binding)
    const cfgRes = loadProjectConfig(binding.projectRoot)
    const configured = cfgRes.ok && cfgRes.configured
    const projectConfig = cfgRes.ok ? cfgRes.config : {
      schemaVersion: 1 as const,
      specFiles: [],
      approval: { requiredFor: [] },
      auditOn: [],
      verification: [],
    }
    const configPath = cfgRes.configPath

    const specSet = new Set(projectConfig.specFiles.map((s) => s.toLowerCase()))
    const protectedSet = new Set(projectConfig.approval.requiredFor.map((s) => s.toLowerCase()))
    const metaMap = this.getStoredDocMetaMap(projectId)
    const precedents = this.listAllPrecedentsForProject(projectId)
    const cases = this.listCasesWithTimeline(binding.projectRoot)
    const historyByPath = this.getAllFileRevisionHistories(projectId, worktreeId)
    const snapshotCache = new Map<string, ReturnType<typeof captureWorktreeSnapshot>>()

    const paths = this.collectCandidatePaths(binding, projectId, worktreeId, projectConfig, configured, snapshotCache)
    const documents: ArchiveDocumentSummary[] = paths.map((relPath) => {
      const lowerRel = relPath.toLowerCase()
      const snap = snapshotCache.get(lowerRel) ?? captureWorktreeSnapshot(binding.worktreeRoot, relPath)
      const exists = snap.status === 'ok' && snap.exists
      const content = exists ? snap.text : null
      const meta = metaMap.get(lowerRel)
      const history = historyByPath.get(relPath) ?? []
      const pending = history.find((h) => h.state === 'pending_review' || h.state === 'draft')
      const proposalIds = new Set(history.map((h) => h.proposalId))

      const linkedCases = cases.filter((c) => {
        const anchorFile = typeof c.anchors.file === 'string' ? c.anchors.file.replaceAll('\\', '/').toLowerCase() : ''
        const anchorPath = typeof c.anchors.path === 'string' ? c.anchors.path.replaceAll('\\', '/').toLowerCase() : ''
        return (
          anchorFile === lowerRel ||
          anchorPath === lowerRel ||
          (c.graduatedProposalId !== null && proposalIds.has(c.graduatedProposalId))
        )
      })
      const linkedCaseIds = new Set(linkedCases.map((c) => c.caseId))
      const linkedPrecedents = precedents.filter(
        (p) =>
          p.targetObject.toLowerCase() === lowerRel ||
          p.caseIds.some((cid) => linkedCaseIds.has(cid)),
      )

      return {
        path: relPath,
        category: meta?.category ?? classifyArchivePath(relPath),
        title: meta?.title || defaultTitleFromContentOrPath(relPath, content),
        description: meta?.description ?? '',
        exists,
        protected: protectedSet.has(lowerRel),
        inSpecFiles: specSet.has(lowerRel),
        trackedByProposals: history.length > 0,
        sha256: exists ? snap.sha256 : null,
        lineCount: content !== null ? content.split(/\r?\n/).length : 0,
        byteSize: exists ? snap.bytes.byteLength : 0,
        pendingProposalId: pending?.proposalId ?? null,
        revisionCount: history.length,
        linkedCaseCount: linkedCases.length,
        linkedPrecedentCount: linkedPrecedents.length,
        updatedAt: history[0]?.createdAt ?? meta?.updatedAt ?? null,
      }
    })

    return {
      configured,
      configPath,
      projectConfig,
      documents,
      precedents,
      cases,
    }
  }

  getDocumentDetail(
    binding: { readonly projectRoot: string; readonly worktreeRoot: string },
    rawPath: string,
    preloadedOverview?: ArchiveOverviewResult,
  ): ArchiveDocumentDetail | null {
    const norm = normalizeWorktreeRelativePath(rawPath)
    if (!norm.ok) return null
    const relPath = norm.relPath

    const overview = preloadedOverview ?? this.listArchives(binding)
    const { projectId, worktreeId } = resolveBindingIds(binding)
    const snap = captureWorktreeSnapshot(binding.worktreeRoot, relPath)
    if (snap.status === 'unsupported') return null

    const exists = snap.exists
    const content = exists ? snap.text : null
    const history = this.getFileRevisionHistory(projectId, worktreeId, relPath)
    const existingSummary = overview.documents.find((d) => d.path.toLowerCase() === relPath.toLowerCase())
    const proposalIds = new Set(history.map((h) => h.proposalId))
    const lowerRel = relPath.toLowerCase()

    const linkedCases = overview.cases.filter((c) => {
      const anchorFile = typeof c.anchors.file === 'string' ? c.anchors.file.replaceAll('\\', '/').toLowerCase() : ''
      const anchorPath = typeof c.anchors.path === 'string' ? c.anchors.path.replaceAll('\\', '/').toLowerCase() : ''
      return (
        anchorFile === lowerRel ||
        anchorPath === lowerRel ||
        (c.graduatedProposalId !== null && proposalIds.has(c.graduatedProposalId))
      )
    })
    const linkedCaseIds = new Set(linkedCases.map((c) => c.caseId))
    const linkedPrecedents = overview.precedents.filter(
      (p) =>
        p.targetObject.toLowerCase() === lowerRel ||
        p.caseIds.some((cid) => linkedCaseIds.has(cid)),
    )

    if (!exists && history.length === 0 && !existingSummary) {
      return null
    }

    const meta = this.getStoredDocMetaMap(projectId).get(lowerRel)
    return {
      path: relPath,
      category: existingSummary?.category ?? meta?.category ?? classifyArchivePath(relPath),
      title: existingSummary?.title ?? meta?.title ?? defaultTitleFromContentOrPath(relPath, content),
      description: existingSummary?.description ?? meta?.description ?? '',
      exists,
      protected: existingSummary?.protected ?? false,
      inSpecFiles: existingSummary?.inSpecFiles ?? false,
      trackedByProposals: history.length > 0,
      sha256: exists ? snap.sha256 : null,
      lineCount: content !== null ? content.split(/\r?\n/).length : 0,
      byteSize: exists ? snap.bytes.byteLength : 0,
      pendingProposalId: existingSummary?.pendingProposalId ?? null,
      revisionCount: history.length,
      linkedCaseCount: linkedCases.length,
      linkedPrecedentCount: linkedPrecedents.length,
      updatedAt: existingSummary?.updatedAt ?? history[0]?.createdAt ?? meta?.updatedAt ?? null,
      content,
      outline: content !== null ? parseMarkdownOutline(content) : [],
      history,
      linkedCases,
      linkedPrecedents,
    }
  }

  saveDocument(
    binding: { readonly projectRoot: string; readonly worktreeRoot: string },
    input: {
      readonly path: string
      readonly content: string
      readonly title?: string
      readonly category?: ArchiveCategory
      readonly description?: string
      readonly rationale: string
      readonly mode: 'propose' | 'apply_now'
      readonly registerInSpecFiles?: boolean
      readonly protectWithApproval?: boolean
      readonly sessionId?: string
    },
  ):
    | {
        readonly ok: true
        readonly mode: 'propose' | 'apply_now'
        readonly proposalId: string
        readonly review: ReviewView
        readonly detail: ArchiveDocumentDetail | null
      }
    | {
        readonly ok: false
        readonly status: number
        readonly code: string
        readonly message: string
      } {
    const norm = normalizeWorktreeRelativePath(input.path)
    if (!norm.ok) {
      return { ok: false, status: 400, code: norm.reason, message: norm.detail }
    }
    const relPath = norm.relPath
    if (typeof input.content !== 'string') {
      return { ok: false, status: 400, code: 'invalid_content', message: 'Document content must be a string.' }
    }
    const rationale = input.rationale.trim()
    if (!rationale) {
      return { ok: false, status: 400, code: 'missing_rationale', message: '请填写变更说明（rationale），以保留可溯源记录。' }
    }
    const textCheck = validateUtf8TextBytes(Buffer.from(input.content, 'utf8'))
    if (!textCheck.ok) {
      return { ok: false, status: 400, code: textCheck.reason, message: textCheck.detail }
    }

    const { projectId } = this.proposals.ensureProject(binding)
    const category: ArchiveCategory =
      input.category && VALID_CATEGORIES.has(input.category)
        ? input.category
        : classifyArchivePath(relPath)
    const title = (input.title?.trim() || defaultTitleFromContentOrPath(relPath, input.content)).slice(0, 160)
    const description = (input.description?.trim() || '').slice(0, 400)
    const now = new Date().toISOString()

    this.storage.inTransaction(() => {
      this.storage
        .stmt(
          `INSERT INTO archive_documents (project_id, path, category, title, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id, path) DO UPDATE SET
             category = excluded.category,
             title = excluded.title,
             description = excluded.description,
             updated_at = excluded.updated_at`,
        )
        .run(projectId, relPath, category, title, description, now, now)
    })

    if (input.registerInSpecFiles || input.protectWithApproval) {
      const cfgRes = loadProjectConfig(binding.projectRoot)
      const baseCfg = cfgRes.ok
        ? cfgRes.config
        : {
            schemaVersion: 1 as const,
            specFiles: [],
            approval: { requiredFor: [] },
            auditOn: ['spec-meaning-change', 'spec-scope-change', 'permission-change'],
            verification: [],
          }
      const nextSpecFiles = [...baseCfg.specFiles]
      const nextRequiredFor = [...baseCfg.approval.requiredFor]
      const addUnique = (arr: string[], p: string): void => {
        if (!arr.some((x) => x.toLowerCase() === p.toLowerCase())) {
          arr.push(p)
        }
      }
      if (input.registerInSpecFiles || input.protectWithApproval) {
        addUnique(nextSpecFiles, relPath)
      }
      if (input.protectWithApproval) {
        addUnique(nextRequiredFor, relPath)
      }
      const savedCfg = saveProjectConfig(binding.projectRoot, {
        schemaVersion: 1,
        specFiles: nextSpecFiles,
        approval: { requiredFor: nextRequiredFor },
        auditOn: baseCfg.auditOn,
        verification: baseCfg.verification,
      })
      if (!savedCfg.ok) {
        return { ok: false, status: 400, code: 'config_update_failed', message: savedCfg.message }
      }
    }

    const proposalId = `ARC-${randomUUID().slice(0, 8)}`
    const created = this.proposals.createProposal({
      ...binding,
      proposalId,
      title: `[档案修订] ${title}`,
      rationale,
      evidenceVersion: input.mode === 'apply_now' ? 'archive-ui-direct-edit' : 'archive-ui-proposal',
      changes: [{ path: relPath, afterText: input.content }],
      requestReviewNow: true,
    })
    if (!created.ok) {
      return { ok: false, status: 400, code: created.kind, message: created.message }
    }

    if (input.mode === 'propose') {
      return {
        ok: true,
        mode: 'propose',
        proposalId,
        review: created.review,
        detail: this.getDocumentDetail(binding, relPath),
      }
    }

    const dec = this.proposals.decide({
      ...binding,
      proposalId,
      revision: created.review.revision,
      digest: created.review.reviewDigest,
      decision: 'approve',
      comment: `Direct Archive UI edit approved: ${rationale}`,
      source: {
        kind: 'code_ruler_archive_ui',
        mode: 'direct_edit',
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      },
      opId: `arc-apply-${randomUUID()}`,
    })
    if (!dec.ok) {
      return { ok: false, status: 409, code: dec.kind, message: dec.message }
    }

    const app = this.applyService.applyApproved(dec.decisionId)
    if (!app.ok) {
      return { ok: false, status: 409, code: app.kind, message: app.message }
    }

    const refreshedReview = this.proposals.getReview({
      ...binding,
      proposalId,
      revision: created.review.revision,
    })

    return {
      ok: true,
      mode: 'apply_now',
      proposalId,
      review: refreshedReview ?? created.review,
      detail: this.getDocumentDetail(binding, relPath),
    }
  }

  updatePrecedent(
    projectRoot: string,
    input: {
      readonly precedentId: string
      readonly action: 'revoke' | 'update_ruling'
      readonly rulingText?: string
    },
  ):
    | { readonly ok: true; readonly precedent: PrecedentRecord }
    | { readonly ok: false; readonly status: number; readonly code: string; readonly message: string } {
    if (!input.precedentId.trim()) {
      return { ok: false, status: 400, code: 'invalid_input', message: 'precedentId is required.' }
    }

    if (input.action === 'revoke') {
      const res = this.cases.revokePrecedent(projectRoot, input.precedentId.trim())
      if (!res.ok) {
        return { ok: false, status: 404, code: res.kind, message: res.message }
      }
      return { ok: true, precedent: res.precedent }
    }

    const rulingText = input.rulingText?.trim() ?? ''
    if (!rulingText) {
      return { ok: false, status: 400, code: 'invalid_input', message: 'rulingText must be non-empty.' }
    }
    const projectId = computePathId(projectRoot)
    const now = new Date().toISOString()
    const updated = this.storage.inTransaction(() => {
      return this.storage
        .stmt(`UPDATE precedents SET ruling_text = ?, updated_at = ? WHERE project_id = ? AND precedent_id = ?`)
        .run(rulingText, now, projectId, input.precedentId.trim())
    })
    if (Number(updated.changes) !== 1) {
      return { ok: false, status: 404, code: 'not_found', message: `Precedent ${input.precedentId} not found.` }
    }
    const found = this.listAllPrecedentsForProject(projectId).find(
      (p) => p.precedentId === input.precedentId.trim(),
    )
    if (!found) {
      return { ok: false, status: 404, code: 'not_found', message: `Precedent ${input.precedentId} not found.` }
    }
    return { ok: true, precedent: found }
  }
}
