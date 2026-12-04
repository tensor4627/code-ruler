import { ProposalService } from '../../src/proposals/service.ts'
import { StateDatabase } from '../../src/storage/db.ts'

const [, , dataDir, projectRoot, worktreeRoot, proposalId, revStr, digest, decision, opId] = process.argv
if (!dataDir || !projectRoot || !worktreeRoot || !proposalId || !revStr || !digest || !decision || !opId) {
  console.error('Missing arguments')
  process.exit(2)
}

const db = new StateDatabase(dataDir)
try {
  const proposals = new ProposalService(db)
  const result = proposals.decide({
    projectRoot,
    worktreeRoot,
    proposalId,
    revision: Number.parseInt(revStr, 10),
    digest,
    decision: decision as 'approve' | 'return' | 'reject',
    comment: `worker ${decision}`,
    source: { actor: 'concurrent-worker', pid: process.pid },
    opId,
  })
  console.log(JSON.stringify(result))
} finally {
  db.close()
}
