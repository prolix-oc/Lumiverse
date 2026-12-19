import { Database } from 'bun:sqlite';
import { getYearInReviewWithDb } from '../db/year-in-review';
import type { ReviewReportInput } from './year-in-review.service';

// Deliberately bypass connection.ts: a reporting connection must never apply
// write pragmas, migrate, start maintenance, or share the foreground executor.
let db: Database | undefined;
try {
  const input: ReviewReportInput = JSON.parse(await Bun.stdin.text());
  db = new Database(input.path, { readonly: true });
  db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 1000; PRAGMA mmap_size = 0; PRAGMA cache_size = -8192');
  const result = db.transaction(() => getYearInReviewWithDb(db!, input.userId, input.year, input.timeZone, input.now))();
  process.stdout.write(JSON.stringify({ result }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: error instanceof Error ? error.message : 'Unable to calculate review' }));
  process.exitCode = 1;
} finally { db?.close(true); }
