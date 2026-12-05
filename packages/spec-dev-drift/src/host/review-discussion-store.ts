import { randomUUID } from 'node:crypto'
import type { ModelRoute } from '../roles/model-policy.ts'
import type { StateDatabase } from '../storage/db.ts'
import type { ReviewSpecMessage } from './review-spec-model.ts'

export type DiscussionAction = 'ask' | 'edit'
export type DiscussionState = 'queued' | 'running' | 'complete' | 'stopped' | 'error'

interface TurnRow {
  readonly turnId: string
  readonly sessionId: string
  readonly action: DiscussionAction
  readonly question: string
  readonly answer: string
  readonly steeringJson: string
  readonly modelJson: string
  readonly state: DiscussionState
  readonly error: string | null
  readonly generation: number
}

export interface DiscussionTurn extends Omit<TurnRow, 'steeringJson' | 'modelJson'> {
  readonly steering: readonly string[]
  readonly model: ModelRoute
}

const TURN_COLUMNS = `turn_id AS turnId, session_id AS sessionId, action, question, answer,
  steering_json AS steeringJson, model_json AS modelJson, state, error, generation`

function turn(row: TurnRow): DiscussionTurn {
  const { steeringJson, modelJson, ...fields } = row
  return { ...fields, steering: JSON.parse(steeringJson), model: JSON.parse(modelJson) }
}

export class ReviewDiscussionStore {
  private readonly db: StateDatabase

  constructor(db: StateDatabase) {
    this.db = db
  }

  read(annotationId: string): DiscussionTurn[] {
    return (this.db.stmt(
      `SELECT ${TURN_COLUMNS} FROM review_discussion_turns
       WHERE annotation_id = ? ORDER BY rowid`,
    ).all(annotationId) as unknown as TurnRow[]).map(turn)
  }

  get(annotationId: string, turnId: string): DiscussionTurn | null {
    const row = this.db.stmt(
      `SELECT ${TURN_COLUMNS} FROM review_discussion_turns WHERE annotation_id = ? AND turn_id = ?`,
    ).get(annotationId, turnId) as unknown as TurnRow | undefined
    return row ? turn(row) : null
  }

  append(annotationId: string, input: {
    readonly sessionId: string
    readonly action: DiscussionAction
    readonly question: string
    readonly model: ModelRoute
  }): boolean {
    return this.db.inTransaction(() => {
      const result = this.db.stmt(
        `INSERT INTO review_discussion_turns (turn_id, annotation_id, session_id, action, question, model_json, state)
         SELECT ?, a.annotation_id, ?, ?, ?, ?, 'queued' FROM review_annotations a
         WHERE a.annotation_id = ? AND a.status IN ('open', 'submitted')`,
      ).run(randomUUID(), input.sessionId, input.action, input.question, JSON.stringify(input.model), annotationId)
      if (Number(result.changes) === 0) return false
      this.resume(annotationId)
      return true
    })
  }

  startNext(annotationId: string): DiscussionTurn | null {
    return this.db.inTransaction(() => {
      if (this.isPaused(annotationId)) return null
      const row = this.db.stmt(
        `SELECT ${TURN_COLUMNS} FROM review_discussion_turns
         WHERE annotation_id = ? AND state = 'queued'
           AND NOT EXISTS (
             SELECT 1 FROM review_inline_anchors i WHERE i.annotation_id = ? AND i.phase IS NOT NULL
           )
           AND NOT EXISTS (
             SELECT 1 FROM review_discussion_turns running WHERE running.annotation_id = ? AND running.state = 'running'
           )
         ORDER BY rowid LIMIT 1`,
      ).get(annotationId, annotationId, annotationId) as unknown as TurnRow | undefined
      if (!row) return null
      const result = this.db.stmt(
        "UPDATE review_discussion_turns SET state = 'running' WHERE turn_id = ? AND state = 'queued'",
      ).run(row.turnId)
      return Number(result.changes) > 0 ? { ...turn(row), state: 'running' } : null
    })
  }

  steer(annotationId: string, target: DiscussionTurn, text: string, model?: ModelRoute): boolean {
    const steering = [...target.steering, text]
    if (steering.length > 16 || steering.join('\n').length > 16_000) return false
    const update = this.db.stmt(
      `UPDATE review_discussion_turns SET steering_json = ?, model_json = COALESCE(?, model_json), generation = generation + 1
       WHERE annotation_id = ? AND turn_id = ? AND state = 'running' AND generation = ?`,
    ).run(JSON.stringify(steering), model ? JSON.stringify(model) : null, annotationId, target.turnId, target.generation)
    return Number(update.changes) > 0
  }

  cancel(annotationId: string, turnId: string): boolean {
    return this.db.inTransaction(() => {
      const target = this.get(annotationId, turnId)
      if (target?.state !== 'running' && target?.state !== 'queued') return false
      this.db.stmt(
        `UPDATE review_discussion_turns SET state = 'stopped', generation = generation + 1, error = NULL
         WHERE annotation_id = ? AND turn_id = ?`,
      ).run(annotationId, turnId)
      if (target.state === 'running') {
        this.db.stmt('INSERT OR IGNORE INTO review_discussion_pauses (annotation_id) VALUES (?)').run(annotationId)
      }
      return true
    })
  }

  isPaused(annotationId: string): boolean {
    return !!this.db.stmt('SELECT 1 FROM review_discussion_pauses WHERE annotation_id = ?').get(annotationId)
  }

  resume(annotationId: string): void {
    this.db.stmt('DELETE FROM review_discussion_pauses WHERE annotation_id = ?').run(annotationId)
  }

  writeAnswer(turn: DiscussionTurn, answer: string, state: 'running' | 'complete' | 'error', error?: string): boolean {
    const update = this.db.stmt(
      `UPDATE review_discussion_turns SET answer = ?, state = ?, error = ?
       WHERE turn_id = ? AND generation = ? AND state = 'running'`,
    ).run(answer, state, error ?? null, turn.turnId, turn.generation)
    return Number(update.changes) > 0
  }

  recover(): void {
    this.db.inTransaction(() => {
      this.db.stmt(
        `INSERT OR IGNORE INTO review_discussion_pauses (annotation_id)
         SELECT DISTINCT annotation_id FROM review_discussion_turns WHERE state IN ('queued', 'running')`,
      ).run()
      this.db.stmt(
        `UPDATE review_discussion_turns SET state = 'stopped', generation = generation + 1,
           error = '上次讨论被中断，已保留收到的内容。' WHERE state = 'running'`,
      ).run()
    })
  }
}

export function readReviewDiscussionContext(db: StateDatabase, annotationId: string): readonly ReviewSpecMessage[] {
  const rows = db.stmt(
    `SELECT question, answer, steering_json FROM review_discussion_turns
     WHERE annotation_id = ? AND state = 'complete' AND action = 'ask'
     ORDER BY rowid DESC LIMIT 8`,
  ).all(annotationId) as Array<{ question: string; answer: string; steering_json: string }>
  const history: ReviewSpecMessage[] = []
  let remaining = 16_000
  for (const row of rows) {
    const steering: string[] = JSON.parse(row.steering_json)
    const prompt = [row.question, ...steering].join('\n').slice(0, 8_000)
    if (remaining <= prompt.length) break
    const answer = row.answer.slice(0, remaining - prompt.length)
    remaining -= prompt.length + answer.length
    history.unshift({ role: 'user', text: prompt }, { role: 'assistant', text: answer })
  }
  return history
}
