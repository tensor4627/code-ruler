import { ApplyService } from '../../src/proposals/apply.ts'
import { StateDatabase } from '../../src/storage/db.ts'

const [, , dataDir, decisionId, mode] = process.argv
if (!dataDir || !decisionId || (mode !== 'after-decision' && mode !== 'after-file')) {
  console.error('Usage: crash-apply.ts <dataDir> <decisionId> <after-decision|after-file>')
  process.exit(2)
}

const db = new StateDatabase(dataDir)
const apply = new ApplyService(db)
apply.applyApproved(decisionId, {
  afterDecisionCommitted: () => {
    if (mode === 'after-decision') {
      process.kill(process.pid, 'SIGKILL')
    }
  },
  afterFileWritten: (index) => {
    if (mode === 'after-file' && index === 0) {
      process.kill(process.pid, 'SIGKILL')
    }
  },
})
db.close()
