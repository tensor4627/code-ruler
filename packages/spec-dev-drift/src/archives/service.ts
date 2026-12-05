import { randomUUID } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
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
  type SnapshotResult,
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
const HTML_BLOCK_TAG = /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[ \t]|\/?>|$)/i

type ArchiveBinding = { readonly projectRoot: string; readonly worktreeRoot: string }
type ArchiveLinks = Pick<ArchiveDocumentDetail, 'linkedCases' | 'linkedPrecedents'>
type StoredArchiveDocument = Pick<ArchiveDocumentSummary, 'path' | 'category' | 'title' | 'description' | 'updatedAt'>
interface ArchiveRevisionSummary {
  count: number
  pendingProposalId: string | null
  readonly updatedAt: string
  readonly proposalIds: Set<string>
}

function indexValue<K, V>(index: Map<K, V[]>, key: K, value: V): void {
  const list = index.get(key)
  if (list) list.push(value)
  else index.set(key, [value])
}

function indexArchiveLinks(
  documents: Iterable<readonly [path: string, proposalIds: Iterable<string>]>,
  { cases, precedents }: Pick<ArchiveOverviewResult, 'cases' | 'precedents'>,
): (path: string) => ArchiveLinks {
  const knownPaths = new Set<string>()
  const pathsByProposal = new Map<string, string[]>()
  for (const [path, proposalIds] of documents) {
    const key = path.toLowerCase()
    knownPaths.add(key)
    for (const id of proposalIds) indexValue(pathsByProposal, id, key)
  }

  const casesByPath = new Map<string, ArchiveCaseEntry[]>()
  const pathsByCase = new Map<string, Set<string>>()
  for (const entry of cases) {
    const paths = new Set(
      entry.graduatedProposalId === null ? undefined : pathsByProposal.get(entry.graduatedProposalId),
    )
    for (const value of [entry.anchors.file, entry.anchors.path]) {
      if (typeof value !== 'string') continue
      const key = value.replaceAll('\\', '/').toLowerCase()
      if (knownPaths.has(key)) paths.add(key)
    }
    if (!paths.size) continue
    pathsByCase.set(entry.caseId, paths)
    for (const key of paths) indexValue(casesByPath, key, entry)
  }

  const precedentsByPath = new Map<string, PrecedentRecord[]>()
  for (const entry of precedents) {
    const paths = new Set<string>()
    const target = entry.targetObject.toLowerCase()
    if (knownPaths.has(target)) paths.add(target)
    for (const id of entry.caseIds) {
      for (const key of pathsByCase.get(id) ?? []) paths.add(key)
    }
    for (const key of paths) indexValue(precedentsByPath, key, entry)
  }

  return (path) => ({
    linkedCases: casesByPath.get(path) ?? [],
    linkedPrecedents: precedentsByPath.get(path) ?? [],
  })
}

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

function htmlBlockEnd(line: string): RegExp | undefined {
  const rawTag = /^<(script|pre|style|textarea)(?=[ \t>]|$)/i.exec(line)?.[1]
  if (rawTag) return new RegExp(`</${rawTag}>`, 'i')
  if (line.startsWith('<!--')) return /-->/
  if (line.startsWith('<?')) return /\?>/
  if (line.startsWith('<![CDATA[')) return /\]\]>/
  if (/^<![A-Z]/.test(line)) return />/
  if (HTML_BLOCK_TAG.test(line)) return /^[ \t]*$/
}

function* markdownOutline(text: string): Generator<ArchiveOutlineItem> {
  let lineNumber = 0
  let fence = ''
  let htmlEnd: RegExp | undefined
  for (const [, rawLine] of text.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    lineNumber += 1
    // Four columns of indentation make this code, even if it resembles a fence.
    const line = rawLine.replace(/^ {0,3}/, '')
    if (fence) {
      const close = /^(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1]
      if (close?.startsWith(fence)) fence = ''
      continue
    }
    if (htmlEnd) {
      if (htmlEnd.test(line)) htmlEnd = undefined
      continue
    }
    if (line.startsWith('<')) {
      htmlEnd = htmlBlockEnd(line)
      if (htmlEnd?.test(line)) htmlEnd = undefined
      continue
    }
    if (line.startsWith('`') || line.startsWith('~')) {
      const open = /^(`{3,}|~{3,})(.*)$/.exec(line)
      if (open && (open[1][0] === '~' || !open[2].includes('`'))) fence = open[1]
      continue
    }
    if (!line.startsWith('#')) continue
    const match = /^(#{1,6})(?=[ \t]|$)(.*)$/.exec(line)
    if (!match) continue
    const heading = match[2].replace(/[ \t]+#+[ \t]*$/, '').trim()
    if (!heading) continue
    const tag = CLAUSE_TAG_RE.exec(heading)?.[0]
    yield { heading, level: match[1].length, line: lineNumber, clauseId: tag?.replace(/\s+/g, '') ?? null }
  }
}

export function parseMarkdownOutline(text: string): ArchiveOutlineItem[] {
  return [...markdownOutline(text)]
}

function defaultTitleFromContentOrPath(relPath: string, content: string | null): string {
  let first: string | undefined
  for (const item of markdownOutline(content ?? '')) {
    if (item.level === 1) return item.heading
    first ??= item.heading
  }
  return first ?? (basename(relPath) || relPath)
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

function lineCount(content: string | null): number {
  return content === null ? 0 : 1 + (content.match(/\r\n?|\n/g)?.length ?? 0)
}

function tryResolveWorktree(root: string): string | undefined {
  try {
    return realpathSync(root)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
  }
}

function findStoredDocument(
  index: Map<string, StoredArchiveDocument[]>,
  worktreeRoot: string,
  path: string,
): StoredArchiveDocument | undefined {
  const group = index.get(path.toLowerCase())
  if (!group) return undefined
  const exact = group.find((entry) => entry.path === path)
  if (exact) return exact
  for (const entry of group) {
    try {
      if (realpathSync.native(join(worktreeRoot, path)) === realpathSync.native(join(worktreeRoot, entry.path))) {
        return entry
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
    }
  }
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
    worktreeRoot: string,
    config: ProjectConfig,
    configured: boolean,
    revisionPaths: Iterable<string>,
    storedPaths: Iterable<string>,
    snapshot: (path: string) => SnapshotResult,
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

    for (const path of config.specFiles) addPath(path)
    for (const path of config.approval.requiredFor) addPath(path)
    if (configured) addPath(PROJECT_CONFIG_REL_PATH)
    for (const path of revisionPaths) addPath(path)
    for (const path of storedPaths) addPath(path)

    // Bounded root governance files
    for (const name of ROOT_GOVERNANCE_FILES) {
      const snap = snapshot(name)
      if (snap.status === 'ok' && snap.exists && snap.bytes.byteLength <= MAX_DOC_BYTES) {
        addPath(snap.path)
      }
    }

    // Bounded subdirectories walk (specs/, docs/, .dsh/)
    let discovered = 0
    const walkDir = (relDir: string, depth: number): void => {
      if (depth > 3 || discovered >= MAX_DISCOVERED_FILES) return
      const absDir = join(worktreeRoot, relDir)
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
          const snap = snapshot(childRel)
          if (snap.status === 'ok' && snap.exists && snap.bytes.byteLength <= MAX_DOC_BYTES) {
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

  private indexStoredDocuments(projectId: string): Map<string, StoredArchiveDocument[]> {
    const rows = this.storage
      .stmt(`SELECT path, category, title, description, updated_at FROM archive_documents WHERE project_id = ?`)
      .all(projectId) as Array<{
      path: string
      category: ArchiveCategory
      title: string
      description: string
      updated_at: string
    }>
    const index = new Map<string, StoredArchiveDocument[]>()
    for (const r of rows) {
      indexValue(index, r.path.toLowerCase(), {
        path: r.path,
        category: r.category,
        title: r.title,
        description: r.description,
        updatedAt: r.updated_at,
      })
    }
    return index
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

  private summarizeFileRevisions(projectId: string, worktreeId: string): Map<string, ArchiveRevisionSummary> {
    const rows = this.storage
      .stmt(
        `SELECT rf.path, r.proposal_id, r.state, r.created_at
         FROM revision_files rf
         JOIN revisions r ON r.revision_id = rf.revision_id
         WHERE r.project_id = ? AND r.worktree_id = ?
         ORDER BY r.created_at DESC, r.revision DESC`,
      )
      .all(projectId, worktreeId) as Array<{
      path: string
      proposal_id: string
      state: RevisionState
      created_at: string
    }>
    const byPath = new Map<string, ArchiveRevisionSummary>()
    for (const r of rows) {
      const pendingId = r.state === 'pending_review' || r.state === 'draft' ? r.proposal_id : null
      const summary = byPath.get(r.path)
      if (summary) {
        summary.count += 1
        summary.pendingProposalId ??= pendingId
        summary.proposalIds.add(r.proposal_id)
      } else {
        byPath.set(r.path, {
          count: 1,
          pendingProposalId: pendingId,
          updatedAt: r.created_at,
          proposalIds: new Set([r.proposal_id]),
        })
      }
    }
    return byPath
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

  listArchives(binding: ArchiveBinding): ArchiveOverviewResult {
    return this.readArchiveOverview(binding).overview
  }

  listArchivesWithDocument(
    binding: ArchiveBinding,
    preferredPath?: string,
  ): ArchiveOverviewResult & { readonly activeDocument: ArchiveDocumentDetail | null } {
    const { overview, snapshot } = this.readArchiveOverview(binding)
    const path = preferredPath ?? overview.documents[0]?.path
    const normalized = path ? normalizeWorktreeRelativePath(path) : null
    return {
      ...overview,
      activeDocument: normalized?.ok ? this.readDocumentDetail(binding, normalized.relPath, overview, snapshot) : null,
    }
  }

  private readArchiveOverview(binding: ArchiveBinding) {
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
    const metadata = this.indexStoredDocuments(projectId)
    const precedents = this.listAllPrecedentsForProject(projectId)
    const cases = this.listCasesWithTimeline(binding.projectRoot)
    const historyByPath = this.summarizeFileRevisions(projectId, worktreeId)
    const realWorktree = tryResolveWorktree(binding.worktreeRoot)
    const snapshots = new Map<string, SnapshotResult>()
    const snapshot = (path: string): SnapshotResult => {
      // Preserve path spelling. Two paths that fold to the same key may be distinct files.
      const key = path.normalize('NFC')
      const existing = snapshots.get(key)
      if (existing) return existing
      const result = captureWorktreeSnapshot(binding.worktreeRoot, key, realWorktree)
      snapshots.set(key, result)
      return result
    }

    const storedPaths = [...metadata.values()].flatMap((group) => group.map(({ path }) => path))
    const paths = this.collectCandidatePaths(
      binding.worktreeRoot, projectConfig, configured, historyByPath.keys(), storedPaths, snapshot,
    )
    const getLinks = indexArchiveLinks(paths.map((path) => [path, historyByPath.get(path)?.proposalIds ?? []]), { cases, precedents })
    const documents: ArchiveDocumentSummary[] = paths.map((relPath) => {
      const lowerRel = relPath.toLowerCase()
      const snap = snapshot(relPath)
      const exists = snap.status === 'ok' && snap.exists
      const content = exists ? snap.text : null
      const meta = findStoredDocument(metadata, binding.worktreeRoot, relPath)
      const history = historyByPath.get(relPath)
      const { linkedCases, linkedPrecedents } = getLinks(lowerRel)

      return {
        path: relPath,
        category: meta?.category ?? classifyArchivePath(relPath),
        title: meta?.title || defaultTitleFromContentOrPath(relPath, content),
        description: meta?.description ?? '',
        exists,
        protected: protectedSet.has(lowerRel),
        inSpecFiles: specSet.has(lowerRel),
        trackedByProposals: history !== undefined,
        sha256: exists ? snap.sha256 : null,
        lineCount: lineCount(content),
        byteSize: exists ? snap.bytes.byteLength : 0,
        pendingProposalId: history?.pendingProposalId ?? null,
        revisionCount: history?.count ?? 0,
        linkedCaseCount: linkedCases.length,
        linkedPrecedentCount: linkedPrecedents.length,
        updatedAt: history?.updatedAt ?? meta?.updatedAt ?? null,
      }
    })

    return {
      overview: { configured, configPath, projectConfig, documents, precedents, cases },
      snapshot,
    }
  }

  getDocumentDetail(
    binding: ArchiveBinding,
    rawPath: string,
    preloadedOverview?: ArchiveOverviewResult,
  ): ArchiveDocumentDetail | null {
    const normalized = normalizeWorktreeRelativePath(rawPath)
    if (!normalized.ok) return null
    if (preloadedOverview) return this.readDocumentDetail(binding, normalized.relPath, preloadedOverview)
    const { overview, snapshot } = this.readArchiveOverview(binding)
    return this.readDocumentDetail(binding, normalized.relPath, overview, snapshot)
  }

  private readDocumentDetail(
    binding: ArchiveBinding,
    relPath: string,
    overview: ArchiveOverviewResult,
    snapshot = (path: string) => captureWorktreeSnapshot(binding.worktreeRoot, path),
  ): ArchiveDocumentDetail | null {
    const { projectId, worktreeId } = resolveBindingIds(binding)
    const snap = snapshot(relPath)
    if (snap.status === 'unsupported') return null

    const exists = snap.exists
    const content = exists ? snap.text : null
    const history = this.getFileRevisionHistory(projectId, worktreeId, relPath)
    const existingSummary = overview.documents.find((d) => d.path === relPath)
    const lowerRel = relPath.toLowerCase()

    if (!exists && history.length === 0 && !existingSummary) {
      return null
    }

    const { linkedCases, linkedPrecedents } = indexArchiveLinks(
      [[relPath, new Set(history.map((h) => h.proposalId))]], overview,
    )(lowerRel)
    const meta = existingSummary ? undefined : findStoredDocument(this.indexStoredDocuments(projectId), binding.worktreeRoot, relPath)
    const pending = history.find((h) => h.state === 'pending_review' || h.state === 'draft')
    return {
      path: relPath,
      category: existingSummary?.category ?? meta?.category ?? classifyArchivePath(relPath),
      title: existingSummary?.title ?? meta?.title ?? defaultTitleFromContentOrPath(relPath, content),
      description: existingSummary?.description ?? meta?.description ?? '',
      exists,
      protected: existingSummary?.protected ?? overview.projectConfig.approval.requiredFor.some((path) => path.toLowerCase() === lowerRel),
      inSpecFiles: existingSummary?.inSpecFiles ?? overview.projectConfig.specFiles.some((path) => path.toLowerCase() === lowerRel),
      trackedByProposals: history.length > 0,
      sha256: exists ? snap.sha256 : null,
      lineCount: lineCount(content),
      byteSize: exists ? snap.bytes.byteLength : 0,
      pendingProposalId: pending?.proposalId ?? null,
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
