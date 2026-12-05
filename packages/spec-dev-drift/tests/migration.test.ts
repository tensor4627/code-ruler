import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { CaseService } from '../src/cases/service.ts'
import { computePathId } from '../src/core/digest.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { CURRENT_SCHEMA_VERSION, StateDatabase } from '../src/storage/db.ts'

test('schema v1 -> v3 migration creates pre-migration VACUUM backup, preserves rows, and unlocks cross-project ID reuse', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-mig-v1-'))
  const dataDir = join(root, 'data')
  const wtA = join(root, 'projA')
  const wtB = join(root, 'projB')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(wtA, { recursive: true })
  mkdirSync(wtB, { recursive: true })
  writeFileSync(join(wtA, 'doc.md'), 'before A\n', 'utf8')
  writeFileSync(join(wtB, 'doc.md'), 'before B\n', 'utf8')

  const projAId = computePathId(wtA)
  const now = '2030-01-01T00:00:00.000Z'

  // Seed a genuine v1 SQLite database using exact v1 DDL
  const v1DbPath = join(dataDir, 'state.sqlite')
  const rawV1 = new DatabaseSync(v1DbPath)
  try {
    rawV1.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE projects (
        project_id TEXT NOT NULL, project_root TEXT NOT NULL,
        worktree_id TEXT NOT NULL, worktree_root TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, worktree_id)
      );
      CREATE TABLE proposals (
        proposal_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, worktree_id TEXT NOT NULL,
        title TEXT NOT NULL, current_revision INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id, worktree_id) REFERENCES projects(project_id, worktree_id)
      );
      CREATE TABLE revisions (
        revision_id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, project_id TEXT NOT NULL,
        worktree_id TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL,
        rationale TEXT NOT NULL, evidence_version TEXT NOT NULL,
        review_digest TEXT NOT NULL, short_code TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(proposal_id, revision),
        FOREIGN KEY (proposal_id) REFERENCES proposals(proposal_id) ON DELETE CASCADE
      );
      CREATE TABLE revision_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT, revision_id TEXT NOT NULL, path TEXT NOT NULL,
        op TEXT NOT NULL, before_exists INTEGER NOT NULL, after_exists INTEGER NOT NULL,
        before_sha TEXT, after_sha TEXT, before_blob BLOB, after_blob BLOB, diff_patch TEXT NOT NULL,
        UNIQUE(revision_id, path),
        FOREIGN KEY (revision_id) REFERENCES revisions(revision_id) ON DELETE CASCADE
      );
      CREATE TABLE decisions (
        decision_id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, revision_id TEXT NOT NULL UNIQUE,
        revision INTEGER NOT NULL, project_id TEXT NOT NULL, worktree_id TEXT NOT NULL,
        review_digest TEXT NOT NULL, decision TEXT NOT NULL, comment TEXT NOT NULL,
        source_json TEXT NOT NULL, op_id TEXT NOT NULL UNIQUE, decided_at TEXT NOT NULL,
        FOREIGN KEY (revision_id) REFERENCES revisions(revision_id) ON DELETE CASCADE
      );
      CREATE TABLE apply_operations (
        apply_op_id TEXT PRIMARY KEY, decision_id TEXT NOT NULL UNIQUE, proposal_id TEXT NOT NULL,
        revision_id TEXT NOT NULL, project_id TEXT NOT NULL, worktree_id TEXT NOT NULL,
        worktree_root TEXT NOT NULL, status TEXT NOT NULL, error_message TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY (decision_id) REFERENCES decisions(decision_id) ON DELETE CASCADE,
        FOREIGN KEY (revision_id) REFERENCES revisions(revision_id) ON DELETE CASCADE
      );
      CREATE TABLE apply_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT, apply_op_id TEXT NOT NULL, path TEXT NOT NULL,
        op TEXT NOT NULL, before_sha TEXT, after_sha TEXT, after_blob BLOB,
        status TEXT NOT NULL, detail TEXT, updated_at TEXT NOT NULL,
        UNIQUE(apply_op_id, path),
        FOREIGN KEY (apply_op_id) REFERENCES apply_operations(apply_op_id) ON DELETE CASCADE
      );
      CREATE TABLE handoffs (
        handoff_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, worktree_id TEXT NOT NULL,
        from_role TEXT NOT NULL, to_role TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE cases (
        case_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, worktree_id TEXT NOT NULL,
        source_key TEXT NOT NULL, source_json TEXT NOT NULL, intent TEXT NOT NULL,
        diff_ref TEXT NOT NULL, anchors_json TEXT NOT NULL, scope_json TEXT NOT NULL,
        status TEXT NOT NULL, graduated_proposal_id TEXT, graduated_revision_id TEXT,
        graduated_revision INTEGER, graduated_digest TEXT, graduated_decision_id TEXT,
        graduated_clause_ref TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(project_id, source_key)
      );
      CREATE TABLE case_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, case_id TEXT NOT NULL,
        event_type TEXT NOT NULL, detail_json TEXT NOT NULL, created_at TEXT NOT NULL,
        FOREIGN KEY (case_id) REFERENCES cases(case_id) ON DELETE CASCADE
      );
      CREATE TABLE precedents (
        precedent_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, case_ids_json TEXT NOT NULL,
        ruling_text TEXT NOT NULL, decision_source_json TEXT NOT NULL,
        target_object TEXT NOT NULL, allowed_operation TEXT NOT NULL,
        valid_from TEXT NOT NULL, valid_until TEXT NOT NULL, max_uses INTEGER NOT NULL,
        used_count INTEGER NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0,
        revision_id TEXT, review_digest TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `)

    rawV1.prepare("INSERT INTO meta (key, value) VALUES ('schemaVersion', '1')").run()
    rawV1
      .prepare('INSERT INTO projects (project_id, project_root, worktree_id, worktree_root, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(projAId, wtA, projAId, wtA, now, now)
    rawV1
      .prepare('INSERT INTO proposals (proposal_id, project_id, worktree_id, title, current_revision, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)')
      .run('SP-01', projAId, projAId, 'Legacy v1 proposal', now, now)
    rawV1
      .prepare(
        `INSERT INTO revisions (revision_id, proposal_id, project_id, worktree_id, revision, state, rationale, evidence_version, review_digest, short_code, created_at, updated_at)
         VALUES ('SP-01@1', 'SP-01', ?, ?, 1, 'applied', 'legacy rationale', 'ev-v1', ?, 'abcdef12', ?, ?)`,
      )
      .run(projAId, projAId, `abcdef12${'0'.repeat(56)}`, now, now)
    rawV1
      .prepare(
        `INSERT INTO revision_files (revision_id, path, op, before_exists, after_exists, before_sha, after_sha, before_blob, after_blob, diff_patch)
         VALUES ('SP-01@1', 'doc.md', 'modify', 1, 1, 'bsha', 'asha', ?, ?, ?)`,
      )
      .run(Buffer.from('before A\n'), Buffer.from('after A\n'), '--- a/doc.md\n+++ b/doc.md\n@@ -1 +1 @@\n-before A\n+after A\n')
    rawV1
      .prepare(
        `INSERT INTO decisions (decision_id, proposal_id, revision_id, revision, project_id, worktree_id, review_digest, decision, comment, source_json, op_id, decided_at)
         VALUES ('DEC-V1', 'SP-01', 'SP-01@1', 1, ?, ?, ?, 'approve', 'ok', '{"actor":"test"}', 'op-v1', ?)`,
      )
      .run(projAId, projAId, `abcdef12${'0'.repeat(56)}`, now)
    rawV1
      .prepare(
        `INSERT INTO apply_operations (apply_op_id, decision_id, proposal_id, revision_id, project_id, worktree_id, worktree_root, status, error_message, created_at, updated_at)
         VALUES ('APP-V1', 'DEC-V1', 'SP-01', 'SP-01@1', ?, ?, ?, 'applied', NULL, ?, ?)`,
      )
      .run(projAId, projAId, wtA, now, now)
    rawV1
      .prepare(
        `INSERT INTO apply_files (apply_op_id, path, op, before_sha, after_sha, after_blob, status, detail, updated_at)
         VALUES ('APP-V1', 'doc.md', 'modify', 'bsha', 'asha', ?, 'done', 'written', ?)`,
      )
      .run(Buffer.from('after A\n'), now)
    rawV1
      .prepare(
        `INSERT INTO cases (case_id, project_id, worktree_id, source_key, source_json, intent, diff_ref, anchors_json, scope_json, status, created_at, updated_at)
         VALUES ('CASE-01', ?, ?, 'E1::C1', '{"sourceEvent":"E1"}', 'Legacy case', 'diff-v1', '{}', '{}', 'EXEMPT', ?, ?)`,
      )
      .run(projAId, projAId, now, now)
    rawV1
      .prepare("INSERT INTO case_events (case_id, event_type, detail_json, created_at) VALUES ('CASE-01', 'OBSERVING', '{}', ?)")
      .run(now)
    rawV1
      .prepare("INSERT INTO case_events (id, case_id, event_type, detail_json, created_at) VALUES (100, 'CASE-01', 'OBSERVING', '{}', ?)")
      .run(now)
    rawV1.exec("DELETE FROM case_events WHERE id = 100;")
    rawV1
      .prepare(
        `INSERT INTO precedents (precedent_id, project_id, case_ids_json, ruling_text, decision_source_json, target_object, allowed_operation, valid_from, valid_until, max_uses, used_count, revoked, created_at, updated_at)
         VALUES ('PREC-01', ?, '["CASE-01"]', 'Legacy ruling', '{"actor":"m"}', 'T1', 'OP1', '2025-01-01T00:00:00Z', '2035-01-01T00:00:00Z', 5, 1, 0, ?, ?)`,
      )
      .run(projAId, now, now)
  } finally {
    rawV1.close()
  }

  // Opening a v1 database backs it up and upgrades it directly to the current schema.
  const migrated = new StateDatabase(dataDir)
  try {
    const version = (migrated.db.prepare("SELECT value FROM meta WHERE key = 'schemaVersion'").get() as { value: string }).value
    assert.equal(version, String(CURRENT_SCHEMA_VERSION))
    assert.deepEqual(migrated.db.prepare('PRAGMA foreign_key_check;').all(), [])
    assert.equal(migrated.stmt("SELECT seq FROM sqlite_sequence WHERE name = 'case_events'").get()?.seq, 100)

    const backups = readdirSync(dataDir).filter((f) => f.startsWith('state.sqlite.bak-pre-migrate-v1-'))
    assert.equal(backups.length, 1)

    const v3Tables = migrated.db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (
          'role_subagent_settings', 'runtime_preferences', 'dispatch_lineage',
          'token_usage_events', 'review_annotations', 'archive_documents'
        ) ORDER BY name ASC`,
      )
      .all() as Array<{ name: string }>
    assert.equal(v3Tables.length, 6)

    const proposals = new ProposalService(migrated)
    const cases = new CaseService(migrated)

    // Verify all legacy rows survived intact
    const legacyReview = proposals.getReview({ projectRoot: wtA, worktreeRoot: wtA, proposalId: 'SP-01', revision: 1 })
    assert.ok(legacyReview)
    assert.equal(legacyReview.state, 'applied')
    assert.equal(legacyReview.decision?.decisionId, 'DEC-V1')
    assert.equal(legacyReview.applyOperation?.applyOpId, 'APP-V1')
    assert.equal(legacyReview.files[0].hunks.length, 1)

    assert.equal(cases.findCases({ projectRoot: wtA })[0].caseId, 'CASE-01')
    assert.equal(
      cases.findPrecedents({ projectRoot: wtA, targetObject: 'T1', operation: 'OP1', at: '2030-06-01T00:00:00Z' })[0].usedCount,
      1,
    )

    // Post-migration: Project B can now independently reuse SP-01, CASE-01, PREC-01!
    const createdB = proposals.createProposal({
      projectRoot: wtB,
      worktreeRoot: wtB,
      proposalId: 'SP-01',
      title: 'Project B proposal with same ID',
      rationale: 'Verify unlocked v2 multi-project isolation',
      evidenceVersion: 'ev-b1',
      changes: [{ path: 'doc.md', afterText: 'after B\n' }],
    })
    assert.equal(createdB.ok, true)

    cases.recordCase({
      projectRoot: wtB,
      worktreeRoot: wtB,
      caseId: 'CASE-01',
      source: { sourceEvent: 'E1', changeId: 'C1', sourceType: 'u' },
      intent: 'Project B case',
      diffRef: 'diff-b1',
      anchors: {},
      scope: {},
    })
    cases.registerPrecedent({
      projectRoot: wtB,
      precedentId: 'PREC-01',
      caseIds: ['CASE-01'],
      rulingText: 'B ruling',
      decisionSource: { actor: 'm' },
      targetObject: 'T1',
      allowedOperation: 'OP1',
      validFrom: '2025-01-01T00:00:00Z',
      validUntil: '2035-01-01T00:00:00Z',
      maxUses: 2,
    })
  } finally {
    migrated.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('schema v2 -> v3 migration creates v2 backup, adds control-plane/analytics/review/archive tables, and keeps existing rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-mig-v2-'))
  const dataDir = join(root, 'data')
  const wt = join(root, 'proj')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(wt, { recursive: true })
  writeFileSync(join(wt, 'spec.md'), 'v2 before\n', 'utf8')

  const dbPath = join(dataDir, 'state.sqlite')
  const rawV2 = new DatabaseSync(dbPath)
  try {
    rawV2.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE projects (
        project_id TEXT NOT NULL, project_root TEXT NOT NULL,
        worktree_id TEXT NOT NULL, worktree_root TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, worktree_id)
      );
      CREATE TABLE proposals (
        proposal_id TEXT NOT NULL, project_id TEXT NOT NULL, worktree_id TEXT NOT NULL,
        title TEXT NOT NULL, current_revision INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, worktree_id, proposal_id)
      );
      CREATE TABLE revisions (
        revision_id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, project_id TEXT NOT NULL,
        worktree_id TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL,
        rationale TEXT NOT NULL, evidence_version TEXT NOT NULL,
        review_digest TEXT NOT NULL, short_code TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE revision_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT, revision_id TEXT NOT NULL, path TEXT NOT NULL,
        op TEXT NOT NULL, before_exists INTEGER NOT NULL, after_exists INTEGER NOT NULL,
        before_sha TEXT, after_sha TEXT, before_blob BLOB, after_blob BLOB, diff_patch TEXT NOT NULL
      );
      CREATE TABLE decisions (
        decision_id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, revision_id TEXT NOT NULL UNIQUE,
        revision INTEGER NOT NULL, project_id TEXT NOT NULL, worktree_id TEXT NOT NULL,
        review_digest TEXT NOT NULL, decision TEXT NOT NULL, comment TEXT NOT NULL,
        source_json TEXT NOT NULL, op_id TEXT NOT NULL UNIQUE, decided_at TEXT NOT NULL
      );
      CREATE TABLE apply_operations (
        apply_op_id TEXT PRIMARY KEY, decision_id TEXT NOT NULL UNIQUE, proposal_id TEXT NOT NULL,
        revision_id TEXT NOT NULL, project_id TEXT NOT NULL, worktree_id TEXT NOT NULL,
        worktree_root TEXT NOT NULL, status TEXT NOT NULL, error_message TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE apply_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT, apply_op_id TEXT NOT NULL, path TEXT NOT NULL,
        op TEXT NOT NULL, before_sha TEXT, after_sha TEXT, after_blob BLOB,
        status TEXT NOT NULL, detail TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE handoffs (
        handoff_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, worktree_id TEXT NOT NULL,
        from_role TEXT NOT NULL, to_role TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE cases (
        case_id TEXT NOT NULL, project_id TEXT NOT NULL, worktree_id TEXT NOT NULL,
        source_key TEXT NOT NULL, source_json TEXT NOT NULL, intent TEXT NOT NULL,
        diff_ref TEXT NOT NULL, anchors_json TEXT NOT NULL, scope_json TEXT NOT NULL,
        status TEXT NOT NULL, graduated_proposal_id TEXT, graduated_revision_id TEXT,
        graduated_revision INTEGER, graduated_digest TEXT, graduated_decision_id TEXT,
        graduated_clause_ref TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, case_id)
      );
      CREATE TABLE case_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, case_id TEXT NOT NULL,
        event_type TEXT NOT NULL, detail_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE precedents (
        precedent_id TEXT NOT NULL, project_id TEXT NOT NULL, case_ids_json TEXT NOT NULL,
        ruling_text TEXT NOT NULL, decision_source_json TEXT NOT NULL,
        target_object TEXT NOT NULL, allowed_operation TEXT NOT NULL,
        valid_from TEXT NOT NULL, valid_until TEXT NOT NULL, max_uses INTEGER NOT NULL,
        used_count INTEGER NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0,
        revision_id TEXT, review_digest TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, precedent_id)
      );
      CREATE TABLE role_model_settings (
        scope TEXT NOT NULL, scope_id TEXT NOT NULL, role TEXT NOT NULL,
        mode TEXT NOT NULL, provider TEXT, model TEXT, reasoning_effort TEXT, updated_at TEXT NOT NULL,
        PRIMARY KEY (scope, scope_id, role)
      );
      INSERT INTO meta (key, value) VALUES ('schemaVersion', '2');
      INSERT INTO role_model_settings (scope, scope_id, role, mode, provider, model, reasoning_effort, updated_at)
      VALUES ('profile', 'default', 'spec', 'explicit', 'openai-codex', 'gpt-5', 'high', '2026-01-01T00:00:00.000Z');
    `)
  } finally {
    rawV2.close()
  }

  const migrated = new StateDatabase(dataDir)
  try {
    const version = (migrated.db.prepare("SELECT value FROM meta WHERE key = 'schemaVersion'").get() as { value: string }).value
    assert.equal(version, String(CURRENT_SCHEMA_VERSION))
    const backups = readdirSync(dataDir).filter((f) => f.startsWith('state.sqlite.bak-pre-migrate-v2-'))
    assert.equal(backups.length, 1)

    const preserved = migrated.db
      .prepare(`SELECT provider, model, reasoning_effort FROM role_model_settings WHERE role = 'spec'`)
      .get() as { provider: string; model: string; reasoning_effort: string }
    assert.equal(preserved.provider, 'openai-codex')
    assert.equal(preserved.model, 'gpt-5')
    assert.equal(preserved.reasoning_effort, 'high')
  } finally {
    migrated.close()
    rmSync(root, { recursive: true, force: true })
  }
})
