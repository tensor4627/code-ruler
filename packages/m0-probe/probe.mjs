import { pathToFileURL } from 'node:url'

export async function checkMemorySqlite() {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE probe (value INTEGER NOT NULL)')
    db.prepare('INSERT INTO probe (value) VALUES (?)').run(17)
    const row = db.prepare('SELECT value FROM probe').get()
    if (row?.value !== 17) throw Error('SQLite probe value mismatch')
    return { probe: 'sdd-m0', sqlite: 'memory-roundtrip', status: 'passed' }
  } finally {
    db.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await checkMemorySqlite()))
  } catch {
    console.error('当前 Node 运行时未通过 SQLite 内存读写探针。')
    process.exitCode = 1
  }
}
