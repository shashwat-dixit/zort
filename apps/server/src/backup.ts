// Nightly backup (hosted pilot D6): a consistent copy of the database, written next to it.
// The host timer copies it out with `docker cp` and uploads it to S3.
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const dbPath = process.env.ZORT_DB_PATH || '/data/zort.sqlite'
const target = join(dirname(dbPath), 'backup.sqlite')
rmSync(target, { force: true })
const db = new DatabaseSync(dbPath)
try {
  db.prepare('VACUUM INTO ?').run(target)
} finally {
  db.close()
}
console.log(target)
