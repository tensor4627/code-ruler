import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const CURRENT_SCHEMA_VERSION = 1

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

export function resolveDefaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.SDD_DATA_DIR?.trim()
  if (override) {
    return resolve(override)
  }
  const dshHomeEnv = env.DSH_HOME?.trim()
  const baseHome = dshHomeEnv ? resolve(dshHomeEnv) : join(homedir(), '.dsh')
  return join(baseHome, 'plugin-data', 'spec-dev-drift', 'v1')
}

export class StateDatabase {
  readonly dbPath: string
  readonly db: DatabaseSync
  private closed = false

  constructor(dataDir?: string) {
    const dir = dataDir ? resolve(dataDir) : resolveDefaultDataDir()
    mkdirSync(dir, { recursive: true })
    this.dbPath = join(dir, 'state.sqlite')
    const existedBefore = existsSync(this.dbPath)
    this.db = new DatabaseSync(this.dbPath)
    this.configurePragmas()
    this.ensureSchema(existedBefore)
  }

  private configurePragmas(): void {
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA busy_timeout = 5000;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec('PRAGMA synchronous = FULL;')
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
          proposal_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          worktree_id TEXT NOT NULL,
          title TEXT NOT NULL,
          current_revision INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (project_id, worktree_id) REFERENCES projects(project_id, worktree_id)
        );

        CREATE INDEX IF NOT EXISTS idx_proposals_project_worktree
          ON proposals(project_id, worktree_id);

        CREATE TABLE IF NOT EXISTS revisions (
          revision_id TEXT PRIMARY KEY,
          proposal_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          worktree_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          state TEXT NOT NULL,
          rationale TEXT NOT NULL,
          evidence_version TEXT NOT NULL,
          review_digest TEXT NOT NULL,
          short_code TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(proposal_id, revision),
          FOREIGN KEY (proposal_id) REFERENCES proposals(proposal_id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_revisions_project_short_code
          ON revisions(project_id, worktree_id, short_code);

        CREATE TABLE IF NOT EXISTS revision_files (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          revision_id TEXT NOT NULL,
          path TEXT NOT NULL,
          op TEXT NOT NULL,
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
          decision TEXT NOT NULL,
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
          status TEXT NOT NULL,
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
          op TEXT NOT NULL,
          before_sha TEXT,
          after_sha TEXT,
          after_blob BLOB,
          status TEXT NOT NULL,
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
          case_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          worktree_id TEXT NOT NULL,
          source_key TEXT NOT NULL,
          source_json TEXT NOT NULL,
          intent TEXT NOT NULL,
          diff_ref TEXT NOT NULL,
          anchors_json TEXT NOT NULL,
          scope_json TEXT NOT NULL,
          status TEXT NOT NULL,
          graduated_proposal_id TEXT,
          graduated_revision_id TEXT,
          graduated_revision INTEGER,
          graduated_digest TEXT,
          graduated_decision_id TEXT,
          graduated_clause_ref TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(project_id, source_key)
        );

        CREATE TABLE IF NOT EXISTS case_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          case_id TEXT NOT NULL,
          event_type TEXT NOT NULL,
          detail_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (case_id) REFERENCES cases(case_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS precedents (
          precedent_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          case_ids_json TEXT NOT NULL,
          ruling_text TEXT NOT NULL,
          decision_source_json TEXT NOT NULL,
          target_object TEXT NOT NULL,
          allowed_operation TEXT NOT NULL,
          valid_from TEXT NOT NULL,
          valid_until TEXT NOT NULL,
          max_uses INTEGER NOT NULL,
          used_count INTEGER NOT NULL DEFAULT 0,
          revoked INTEGER NOT NULL DEFAULT 0,
          revision_id TEXT,
          review_digest TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `)

      this.db
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schemaVersion', ?)")
        .run(String(CURRENT_SCHEMA_VERSION))
    })
  }

  inTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;')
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
      this.db.close()
      this.closed = true
    }
  }
}
