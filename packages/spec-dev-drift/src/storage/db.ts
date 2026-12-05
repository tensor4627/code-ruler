import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'

export const CURRENT_SCHEMA_VERSION = 3

export type RevisionState =
  | 'draft'
  | 'pending_review'
  | 'approved'
  | 'rejected'
  | 'returned'
  | 'superseded'
  | 'baseline_changed'
  | 'applying'
  | 'applied'
  | 'apply_conflict'

export function resolveDefaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.SDD_DATA_DIR?.trim()
  if (override) {
    return resolve(override)
  }
  const dshHomeEnv = env.DSH_HOME?.trim()
  const baseHome = dshHomeEnv ? resolve(dshHomeEnv) : join(homedir(), '.dsh')
  return join(baseHome, 'plugin-data', 'spec-dev-drift', 'v1')
}

const V2_INDEXES_AND_SETTINGS_DDL = `
  CREATE TABLE IF NOT EXISTS role_model_settings (
    scope TEXT NOT NULL CHECK (scope IN ('profile', 'project')),
    scope_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('spec', 'dev', 'drift')),
    mode TEXT NOT NULL CHECK (mode IN ('inherit', 'explicit')),
    provider TEXT,
    model TEXT,
    reasoning_effort TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope, scope_id, role)
  );

  CREATE INDEX IF NOT EXISTS idx_proposals_project_worktree
    ON proposals(project_id, worktree_id, created_at);

  CREATE INDEX IF NOT EXISTS idx_revisions_project_short_code
    ON revisions(project_id, worktree_id, short_code);

  CREATE INDEX IF NOT EXISTS idx_revisions_project_digest
    ON revisions(project_id, worktree_id, review_digest);

  CREATE INDEX IF NOT EXISTS idx_cases_project_status
    ON cases(project_id, status, created_at);

  CREATE INDEX IF NOT EXISTS idx_cases_project_clause
    ON cases(project_id, graduated_clause_ref);

  CREATE INDEX IF NOT EXISTS idx_case_events_project_case
    ON case_events(project_id, case_id);

  CREATE INDEX IF NOT EXISTS idx_precedents_lookup
    ON precedents(project_id, target_object, allowed_operation, revoked);

  CREATE INDEX IF NOT EXISTS idx_handoffs_project_worktree
    ON handoffs(project_id, worktree_id, created_at);

  CREATE INDEX IF NOT EXISTS idx_apply_operations_status
    ON apply_operations(status, created_at);
`

const V3_CONTROL_AND_ANALYTICS_DDL = `
  CREATE TABLE IF NOT EXISTS role_subagent_settings (
    scope TEXT NOT NULL CHECK (scope IN ('profile', 'project')),
    scope_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('spec', 'dev', 'drift')),
    mode TEXT NOT NULL CHECK (mode IN ('inherit', 'explicit')),
    provider TEXT,
    model TEXT,
    reasoning_effort TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope, scope_id, role)
  );

  CREATE TABLE IF NOT EXISTS runtime_preferences (
    scope_id TEXT PRIMARY KEY,
    auto_dispatch_enabled INTEGER NOT NULL DEFAULT 0 CHECK (auto_dispatch_enabled IN (0, 1)),
    max_parallel_dev INTEGER NOT NULL DEFAULT 2 CHECK (max_parallel_dev BETWEEN 1 AND 4),
    allow_role_subagents INTEGER NOT NULL DEFAULT 1 CHECK (allow_role_subagents IN (0, 1)),
    audit_on_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS dispatch_lineage (
    session_id TEXT PRIMARY KEY,
    root_session_id TEXT NOT NULL,
    parent_session_id TEXT,
    project_id TEXT NOT NULL,
    project_root TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('lead', 'spec', 'dev', 'drift')),
    tier TEXT NOT NULL CHECK (tier IN ('primary', 'helper')),
    provider TEXT,
    model TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_dispatch_lineage_root
    ON dispatch_lineage(root_session_id);

  CREATE TABLE IF NOT EXISTS token_usage_events (
    session_id TEXT NOT NULL,
    event_seq INTEGER NOT NULL,
    root_session_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    project_root TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('lead', 'spec', 'dev', 'drift')),
    tier TEXT NOT NULL CHECK (tier IN ('primary', 'helper')),
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    cache_read_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
    cache_write_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
    reasoning_tokens INTEGER NOT NULL DEFAULT 0 CHECK (reasoning_tokens >= 0),
    total_tokens INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
    created_at TEXT NOT NULL,
    PRIMARY KEY (session_id, event_seq)
  );

  CREATE INDEX IF NOT EXISTS idx_usage_created
    ON token_usage_events(created_at);

  CREATE INDEX IF NOT EXISTS idx_usage_project
    ON token_usage_events(project_id, created_at);

  CREATE INDEX IF NOT EXISTS idx_usage_root_session
    ON token_usage_events(root_session_id, created_at);

  CREATE TABLE IF NOT EXISTS review_annotations (
    annotation_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    worktree_id TEXT NOT NULL,
    proposal_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    hunk_index INTEGER,
    line_side TEXT CHECK (line_side IS NULL OR line_side IN ('old', 'new', 'context')),
    line_number INTEGER,
    quote TEXT,
    comment TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'submitted', 'resolved')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_review_annotations_lookup
    ON review_annotations(project_id, worktree_id, proposal_id, revision, status);

  CREATE TABLE IF NOT EXISTS archive_documents (
    project_id TEXT NOT NULL,
    path TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('software_spec', 'dev_spec', 'precedent_doc', 'governance_doc')),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project_id, path)
  );
`

// Independent of revision state so earlier readers can still use the same v3 database.
const REVIEW_SESSIONS_DDL = `
  CREATE TABLE IF NOT EXISTS proposal_review_sessions (
    project_id TEXT NOT NULL,
    worktree_id TEXT NOT NULL,
    proposal_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    PRIMARY KEY (project_id, worktree_id, proposal_id),
    FOREIGN KEY (project_id, worktree_id, proposal_id)
      REFERENCES proposals(project_id, worktree_id, proposal_id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_proposal_review_session
    ON proposal_review_sessions(session_id);
`

const INLINE_REVIEW_DDL = `
  CREATE TABLE IF NOT EXISTS review_inline_anchors (
    annotation_id TEXT PRIMARY KEY REFERENCES review_annotations(annotation_id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('mark', 'note', 'question')),
    color_index INTEGER NOT NULL,
    start_offset INTEGER,
    end_offset INTEGER,
    end_line_number INTEGER,
    focus_start_offset INTEGER,
    focus_end_offset INTEGER,
    focus_quote TEXT,
    focus_line_number INTEGER,
    focus_end_line_number INTEGER,
    unmatched INTEGER NOT NULL DEFAULT 0,
    phase TEXT CHECK (phase IN ('queued', 'processing')),
    error TEXT
  );

  CREATE TABLE IF NOT EXISTS review_annotation_edits (
    revision_id TEXT PRIMARY KEY REFERENCES revisions(revision_id) ON DELETE CASCADE,
    annotation_id TEXT NOT NULL,
    file_path TEXT NOT NULL,
    previous_revision INTEGER NOT NULL,
    start_offset INTEGER NOT NULL,
    end_offset INTEGER NOT NULL,
    text TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS review_discussion_turns (
    turn_id TEXT PRIMARY KEY,
    annotation_id TEXT NOT NULL REFERENCES review_annotations(annotation_id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('ask', 'edit')),
    question TEXT NOT NULL,
    answer TEXT NOT NULL DEFAULT '',
    steering_json TEXT NOT NULL DEFAULT '[]',
    model_json TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'complete', 'stopped', 'error')),
    error TEXT,
    generation INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_review_discussion_annotation
    ON review_discussion_turns(annotation_id);

  CREATE TABLE IF NOT EXISTS review_discussion_pauses (
    annotation_id TEXT PRIMARY KEY REFERENCES review_annotations(annotation_id) ON DELETE CASCADE
  );

  CREATE TRIGGER IF NOT EXISTS discard_resolved_review_discussion
    AFTER UPDATE OF status ON review_annotations
    WHEN NEW.status = 'resolved' AND OLD.status <> 'resolved'
    BEGIN
      DELETE FROM review_discussion_turns WHERE annotation_id = NEW.annotation_id;
      DELETE FROM review_discussion_pauses WHERE annotation_id = NEW.annotation_id;
    END;
`

export class StateDatabase {
  readonly dbPath: string
  readonly db: DatabaseSync
  private readonly stmtCache = new Map<string, StatementSync>()
  private txDepth = 0
  private closed = false

  constructor(dataDir?: string) {
    const dir = dataDir ? resolve(dataDir) : resolveDefaultDataDir()
    mkdirSync(dir, { recursive: true })
    this.dbPath = join(dir, 'state.sqlite')
    const existedBefore = existsSync(this.dbPath)
    this.db = new DatabaseSync(this.dbPath)
    this.configurePragmas()
    this.ensureSchema(existedBefore)
    this.db.exec(REVIEW_SESSIONS_DDL)
    this.db.exec(INLINE_REVIEW_DDL)
  }

  private configurePragmas(): void {
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA busy_timeout = 5000;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec('PRAGMA synchronous = FULL;')
  }

  stmt(sql: string): StatementSync {
    let cached = this.stmtCache.get(sql)
    if (!cached) {
      cached = this.db.prepare(sql)
      this.stmtCache.set(sql, cached)
    }
    return cached
  }

  private ensureSchema(existedBefore: boolean): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)

    const row = this.db
      .prepare("SELECT value FROM meta WHERE key = 'schemaVersion'")
      .get() as { value: string } | undefined

    const existingVersion = row ? Number.parseInt(row.value, 10) : 0
    if (existingVersion === CURRENT_SCHEMA_VERSION) {
      return
    }
    if (existingVersion > CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `Unsupported database schemaVersion ${existingVersion} (expected <= ${CURRENT_SCHEMA_VERSION}).`,
      )
    }

    if (existedBefore && existingVersion === 1) {
      this.backup(`pre-migrate-v1-${Date.now()}`)
      this.migrateV1ToV2()
      this.migrateV2ToV3()
      return
    }

    if (existedBefore && existingVersion === 2) {
      this.backup(`pre-migrate-v2-${Date.now()}`)
      this.migrateV2ToV3()
      return
    }

    if (existedBefore && existingVersion > 0 && existingVersion < CURRENT_SCHEMA_VERSION) {
      this.backup(`pre-migrate-v${existingVersion}-${Date.now()}`)
    }

    this.inTransaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS projects (
          project_id TEXT NOT NULL,
          project_root TEXT NOT NULL,
          worktree_id TEXT NOT NULL,
          worktree_root TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project_id, worktree_id)
        );

        CREATE TABLE IF NOT EXISTS proposals (
          proposal_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          worktree_id TEXT NOT NULL,
          title TEXT NOT NULL,
          current_revision INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project_id, worktree_id, proposal_id),
          FOREIGN KEY (project_id, worktree_id) REFERENCES projects(project_id, worktree_id)
        );

        CREATE TABLE IF NOT EXISTS revisions (
          revision_id TEXT PRIMARY KEY,
          proposal_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          worktree_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          state TEXT NOT NULL CHECK (
            state IN (
              'draft', 'pending_review', 'approved', 'rejected', 'returned',
              'superseded', 'baseline_changed', 'applying', 'applied', 'apply_conflict'
            )
          ),
          rationale TEXT NOT NULL,
          evidence_version TEXT NOT NULL,
          review_digest TEXT NOT NULL,
          short_code TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(project_id, worktree_id, proposal_id, revision),
          FOREIGN KEY (project_id, worktree_id, proposal_id)
            REFERENCES proposals(project_id, worktree_id, proposal_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS revision_files (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          revision_id TEXT NOT NULL,
          path TEXT NOT NULL,
          op TEXT NOT NULL CHECK (op IN ('add', 'modify', 'delete')),
          before_exists INTEGER NOT NULL,
          after_exists INTEGER NOT NULL,
          before_sha TEXT,
          after_sha TEXT,
          before_blob BLOB,
          after_blob BLOB,
          diff_patch TEXT NOT NULL,
          UNIQUE(revision_id, path),
          FOREIGN KEY (revision_id) REFERENCES revisions(revision_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS decisions (
          decision_id TEXT PRIMARY KEY,
          proposal_id TEXT NOT NULL,
          revision_id TEXT NOT NULL UNIQUE,
          revision INTEGER NOT NULL,
          project_id TEXT NOT NULL,
          worktree_id TEXT NOT NULL,
          review_digest TEXT NOT NULL,
          decision TEXT NOT NULL CHECK (decision IN ('approve', 'return', 'reject')),
          comment TEXT NOT NULL,
          source_json TEXT NOT NULL,
          op_id TEXT NOT NULL UNIQUE,
          decided_at TEXT NOT NULL,
          FOREIGN KEY (revision_id) REFERENCES revisions(revision_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS apply_operations (
          apply_op_id TEXT PRIMARY KEY,
          decision_id TEXT NOT NULL UNIQUE,
          proposal_id TEXT NOT NULL,
          revision_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          worktree_id TEXT NOT NULL,
          worktree_root TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('applying', 'applied', 'conflict')),
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (decision_id) REFERENCES decisions(decision_id) ON DELETE CASCADE,
          FOREIGN KEY (revision_id) REFERENCES revisions(revision_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS apply_files (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          apply_op_id TEXT NOT NULL,
          path TEXT NOT NULL,
          op TEXT NOT NULL CHECK (op IN ('add', 'modify', 'delete')),
          before_sha TEXT,
          after_sha TEXT,
          after_blob BLOB,
          status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'conflict')),
          detail TEXT,
          updated_at TEXT NOT NULL,
          UNIQUE(apply_op_id, path),
          FOREIGN KEY (apply_op_id) REFERENCES apply_operations(apply_op_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS handoffs (
          handoff_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          worktree_id TEXT NOT NULL,
          from_role TEXT NOT NULL,
          to_role TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS cases (
          case_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          worktree_id TEXT NOT NULL,
          source_key TEXT NOT NULL,
          source_json TEXT NOT NULL,
          intent TEXT NOT NULL,
          diff_ref TEXT NOT NULL,
          anchors_json TEXT NOT NULL,
          scope_json TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('OBSERVING', 'EXEMPT', 'GRADUATED')),
          graduated_proposal_id TEXT,
          graduated_revision_id TEXT,
          graduated_revision INTEGER,
          graduated_digest TEXT,
          graduated_decision_id TEXT,
          graduated_clause_ref TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project_id, case_id),
          UNIQUE(project_id, source_key)
        );

        CREATE TABLE IF NOT EXISTS case_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id TEXT NOT NULL,
          case_id TEXT NOT NULL,
          event_type TEXT NOT NULL,
          detail_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (project_id, case_id) REFERENCES cases(project_id, case_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS precedents (
          precedent_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          case_ids_json TEXT NOT NULL,
          ruling_text TEXT NOT NULL,
          decision_source_json TEXT NOT NULL,
          target_object TEXT NOT NULL,
          allowed_operation TEXT NOT NULL,
          valid_from TEXT NOT NULL,
          valid_until TEXT NOT NULL,
          max_uses INTEGER NOT NULL CHECK (max_uses > 0),
          used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= max_uses),
          revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
          revision_id TEXT,
          review_digest TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project_id, precedent_id)
        );

        ${V2_INDEXES_AND_SETTINGS_DDL}
        ${V3_CONTROL_AND_ANALYTICS_DDL}
      `)

      this.db
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schemaVersion', ?)")
        .run(String(CURRENT_SCHEMA_VERSION))
    })
  }

  private migrateV1ToV2(): void {
    this.db.exec('PRAGMA foreign_keys = OFF;')
    try {
      this.inTransaction(() => {
        this.db.exec(`
          CREATE TABLE proposals_v2 (
            proposal_id TEXT NOT NULL,
            project_id TEXT NOT NULL,
            worktree_id TEXT NOT NULL,
            title TEXT NOT NULL,
            current_revision INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (project_id, worktree_id, proposal_id),
            FOREIGN KEY (project_id, worktree_id) REFERENCES projects(project_id, worktree_id)
          );
          INSERT INTO proposals_v2 (proposal_id, project_id, worktree_id, title, current_revision, created_at, updated_at)
          SELECT proposal_id, project_id, worktree_id, title, current_revision, created_at, updated_at FROM proposals;

          CREATE TABLE revisions_v2 (
            revision_id TEXT PRIMARY KEY,
            proposal_id TEXT NOT NULL,
            project_id TEXT NOT NULL,
            worktree_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            state TEXT NOT NULL CHECK (
              state IN (
                'draft', 'pending_review', 'approved', 'rejected', 'returned',
                'superseded', 'baseline_changed', 'applying', 'applied', 'apply_conflict'
              )
            ),
            rationale TEXT NOT NULL,
            evidence_version TEXT NOT NULL,
            review_digest TEXT NOT NULL,
            short_code TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(project_id, worktree_id, proposal_id, revision),
            FOREIGN KEY (project_id, worktree_id, proposal_id)
              REFERENCES proposals(project_id, worktree_id, proposal_id) ON DELETE CASCADE
          );
          INSERT INTO revisions_v2 (
            revision_id, proposal_id, project_id, worktree_id, revision, state,
            rationale, evidence_version, review_digest, short_code, created_at, updated_at
          )
          SELECT
            revision_id, proposal_id, project_id, worktree_id, revision, state,
            rationale, evidence_version, review_digest, short_code, created_at, updated_at
          FROM revisions;

          CREATE TABLE revision_files_v2 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            revision_id TEXT NOT NULL,
            path TEXT NOT NULL,
            op TEXT NOT NULL CHECK (op IN ('add', 'modify', 'delete')),
            before_exists INTEGER NOT NULL,
            after_exists INTEGER NOT NULL,
            before_sha TEXT,
            after_sha TEXT,
            before_blob BLOB,
            after_blob BLOB,
            diff_patch TEXT NOT NULL,
            UNIQUE(revision_id, path),
            FOREIGN KEY (revision_id) REFERENCES revisions(revision_id) ON DELETE CASCADE
          );
          INSERT INTO revision_files_v2 (
            id, revision_id, path, op, before_exists, after_exists,
            before_sha, after_sha, before_blob, after_blob, diff_patch
          )
          SELECT
            id, revision_id, path, op, before_exists, after_exists,
            before_sha, after_sha, before_blob, after_blob, diff_patch
          FROM revision_files;

          CREATE TABLE decisions_v2 (
            decision_id TEXT PRIMARY KEY,
            proposal_id TEXT NOT NULL,
            revision_id TEXT NOT NULL UNIQUE,
            revision INTEGER NOT NULL,
            project_id TEXT NOT NULL,
            worktree_id TEXT NOT NULL,
            review_digest TEXT NOT NULL,
            decision TEXT NOT NULL CHECK (decision IN ('approve', 'return', 'reject')),
            comment TEXT NOT NULL,
            source_json TEXT NOT NULL,
            op_id TEXT NOT NULL UNIQUE,
            decided_at TEXT NOT NULL,
            FOREIGN KEY (revision_id) REFERENCES revisions(revision_id) ON DELETE CASCADE
          );
          INSERT INTO decisions_v2 (
            decision_id, proposal_id, revision_id, revision, project_id, worktree_id,
            review_digest, decision, comment, source_json, op_id, decided_at
          )
          SELECT
            decision_id, proposal_id, revision_id, revision, project_id, worktree_id,
            review_digest, decision, comment, source_json, op_id, decided_at
          FROM decisions;

          CREATE TABLE apply_operations_v2 (
            apply_op_id TEXT PRIMARY KEY,
            decision_id TEXT NOT NULL UNIQUE,
            proposal_id TEXT NOT NULL,
            revision_id TEXT NOT NULL,
            project_id TEXT NOT NULL,
            worktree_id TEXT NOT NULL,
            worktree_root TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('applying', 'applied', 'conflict')),
            error_message TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (decision_id) REFERENCES decisions(decision_id) ON DELETE CASCADE,
            FOREIGN KEY (revision_id) REFERENCES revisions(revision_id) ON DELETE CASCADE
          );
          INSERT INTO apply_operations_v2 (
            apply_op_id, decision_id, proposal_id, revision_id, project_id,
            worktree_id, worktree_root, status, error_message, created_at, updated_at
          )
          SELECT
            apply_op_id, decision_id, proposal_id, revision_id, project_id,
            worktree_id, worktree_root, status, error_message, created_at, updated_at
          FROM apply_operations;

          CREATE TABLE apply_files_v2 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            apply_op_id TEXT NOT NULL,
            path TEXT NOT NULL,
            op TEXT NOT NULL CHECK (op IN ('add', 'modify', 'delete')),
            before_sha TEXT,
            after_sha TEXT,
            after_blob BLOB,
            status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'conflict')),
            detail TEXT,
            updated_at TEXT NOT NULL,
            UNIQUE(apply_op_id, path),
            FOREIGN KEY (apply_op_id) REFERENCES apply_operations(apply_op_id) ON DELETE CASCADE
          );
          INSERT INTO apply_files_v2 (
            id, apply_op_id, path, op, before_sha, after_sha, after_blob, status, detail, updated_at
          )
          SELECT
            id, apply_op_id, path, op, before_sha, after_sha, after_blob, status, detail, updated_at
          FROM apply_files;

          CREATE TABLE cases_v2 (
            case_id TEXT NOT NULL,
            project_id TEXT NOT NULL,
            worktree_id TEXT NOT NULL,
            source_key TEXT NOT NULL,
            source_json TEXT NOT NULL,
            intent TEXT NOT NULL,
            diff_ref TEXT NOT NULL,
            anchors_json TEXT NOT NULL,
            scope_json TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('OBSERVING', 'EXEMPT', 'GRADUATED')),
            graduated_proposal_id TEXT,
            graduated_revision_id TEXT,
            graduated_revision INTEGER,
            graduated_digest TEXT,
            graduated_decision_id TEXT,
            graduated_clause_ref TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (project_id, case_id),
            UNIQUE(project_id, source_key)
          );
          INSERT INTO cases_v2 (
            case_id, project_id, worktree_id, source_key, source_json, intent, diff_ref,
            anchors_json, scope_json, status, graduated_proposal_id, graduated_revision_id,
            graduated_revision, graduated_digest, graduated_decision_id, graduated_clause_ref,
            created_at, updated_at
          )
          SELECT
            case_id, project_id, worktree_id, source_key, source_json, intent, diff_ref,
            anchors_json, scope_json, status, graduated_proposal_id, graduated_revision_id,
            graduated_revision, graduated_digest, graduated_decision_id, graduated_clause_ref,
            created_at, updated_at
          FROM cases;

          CREATE TABLE case_events_v2 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id TEXT NOT NULL,
            case_id TEXT NOT NULL,
            event_type TEXT NOT NULL,
            detail_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (project_id, case_id) REFERENCES cases(project_id, case_id) ON DELETE CASCADE
          );
          INSERT INTO case_events_v2 (id, project_id, case_id, event_type, detail_json, created_at)
          SELECT e.id, c.project_id, e.case_id, e.event_type, e.detail_json, e.created_at
          FROM case_events e
          JOIN cases c ON c.case_id = e.case_id;

          CREATE TABLE precedents_v2 (
            precedent_id TEXT NOT NULL,
            project_id TEXT NOT NULL,
            case_ids_json TEXT NOT NULL,
            ruling_text TEXT NOT NULL,
            decision_source_json TEXT NOT NULL,
            target_object TEXT NOT NULL,
            allowed_operation TEXT NOT NULL,
            valid_from TEXT NOT NULL,
            valid_until TEXT NOT NULL,
            max_uses INTEGER NOT NULL CHECK (max_uses > 0),
            used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= max_uses),
            revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
            revision_id TEXT,
            review_digest TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (project_id, precedent_id)
          );
          INSERT INTO precedents_v2 (
            precedent_id, project_id, case_ids_json, ruling_text, decision_source_json,
            target_object, allowed_operation, valid_from, valid_until, max_uses,
            used_count, revoked, revision_id, review_digest, created_at, updated_at
          )
          SELECT
            precedent_id, project_id, case_ids_json, ruling_text, decision_source_json,
            target_object, allowed_operation, valid_from, valid_until, max_uses,
            used_count, revoked, revision_id, review_digest, created_at, updated_at
          FROM precedents;

          DROP TABLE apply_files;
          DROP TABLE apply_operations;
          DROP TABLE decisions;
          DROP TABLE revision_files;
          DROP TABLE revisions;
          DROP TABLE proposals;
          DROP TABLE case_events;
          DROP TABLE cases;
          DROP TABLE precedents;

          ALTER TABLE proposals_v2 RENAME TO proposals;
          ALTER TABLE revisions_v2 RENAME TO revisions;
          ALTER TABLE revision_files_v2 RENAME TO revision_files;
          ALTER TABLE decisions_v2 RENAME TO decisions;
          ALTER TABLE apply_operations_v2 RENAME TO apply_operations;
          ALTER TABLE apply_files_v2 RENAME TO apply_files;
          ALTER TABLE cases_v2 RENAME TO cases;
          ALTER TABLE case_events_v2 RENAME TO case_events;
          ALTER TABLE precedents_v2 RENAME TO precedents;

          ${V2_INDEXES_AND_SETTINGS_DDL}
        `)

        const fkViolations = this.db.prepare('PRAGMA foreign_key_check;').all()
        if (fkViolations.length > 0) {
          throw new Error(`Foreign key check failed during v1->v2 migration: ${JSON.stringify(fkViolations)}`)
        }

        this.db
          .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schemaVersion', ?)")
          .run('2')
      })
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON;')
    }
  }

  private migrateV2ToV3(): void {
    this.inTransaction(() => {
      this.db.exec(V3_CONTROL_AND_ANALYTICS_DDL)
      this.db
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schemaVersion', ?)")
        .run(String(CURRENT_SCHEMA_VERSION))
    })
  }

  inTransaction<T>(fn: () => T): T {
    if (this.txDepth === 0) {
      this.db.exec('BEGIN IMMEDIATE;')
      this.txDepth = 1
      try {
        const result = fn()
        this.db.exec('COMMIT;')
        return result
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;')
        } catch {
          // Ignore rollback failure when connection already rolled back.
        }
        throw err
      } finally {
        this.txDepth = 0
      }
    }

    const spName = `sdd_sp_${this.txDepth}`
    this.txDepth += 1
    this.db.exec(`SAVEPOINT ${spName};`)
    try {
      const result = fn()
      this.db.exec(`RELEASE SAVEPOINT ${spName};`)
      return result
    } catch (err) {
      try {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${spName};`)
        this.db.exec(`RELEASE SAVEPOINT ${spName};`)
      } catch {
        // Ignore savepoint cleanup error.
      }
      throw err
    } finally {
      this.txDepth -= 1
    }
  }

  backup(tag = String(Date.now())): string {
    const dest = `${this.dbPath}.bak-${tag}`
    mkdirSync(dirname(dest), { recursive: true })
    if (existsSync(dest)) {
      rmSync(dest, { force: true })
    }
    const escaped = dest.replaceAll("'", "''")
    this.db.exec(`VACUUM INTO '${escaped}';`)
    return dest
  }

  close(): void {
    if (!this.closed) {
      this.stmtCache.clear()
      this.db.close()
      this.closed = true
    }
  }
}
