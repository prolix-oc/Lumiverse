import { join } from 'node:path';
import { getDatabasePath, getDb, onDbReset } from '../db/connection';
import { getYearInReviewWithDb } from '../db/year-in-review';
import { bunCmd } from '../utils/bun-cmd';
import { configuredBunExecutable } from '../runtime/bun-runtime';
import type { YearInReview } from '../shared/year-in-review';
import { OWNED_BUN_ENV, subprocessSupervisor } from '../utils/subprocess-supervisor';

export interface ReviewReportInput { path: string; userId: string; year: number; timeZone: string; now?: number }
type ReportRunner = (input: ReviewReportInput, signal: AbortSignal) => Promise<YearInReview>;
export class YearInReviewError extends Error {
  readonly name = 'YearInReviewError';
  constructor(message: string, readonly code: 'YEAR_IN_REVIEW_TIMEOUT' | 'YEAR_IN_REVIEW_BUSY' | 'YEAR_IN_REVIEW_FAILED') { super(message); }
}

/** One disposable read-only process. Killing it cannot interrupt a foreground write. */
export async function runReviewReport(input: ReviewReportInput, signal: AbortSignal, entrypoint = join(import.meta.dir, 'year-in-review-subprocess.ts')): Promise<YearInReview> {
  signal.throwIfAborted();
  const args = [entrypoint];
  const cmd = process.env.LUMIVERSE_BUN_METHOD && process.env.LUMIVERSE_BUN_PATH
    ? bunCmd(...args) : [configuredBunExecutable(), ...args];
  const child = subprocessSupervisor.track(Bun.spawn({ cmd, env: { ...process.env, ...OWNED_BUN_ENV }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', windowsHide: true }), 'year-in-review');
  const abort = () => { child.kill('SIGKILL'); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    child.stdin.write(JSON.stringify(input));
    child.stdin.end();
    const [output, diagnostic, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    signal.throwIfAborted();
    let response: { result?: YearInReview; error?: string };
    try { response = JSON.parse(output); }
    catch { throw new YearInReviewError(diagnostic.trim() || 'The review process exited without a result.', 'YEAR_IN_REVIEW_FAILED'); }
    if (exitCode !== 0 || !response.result) throw new YearInReviewError(response.error || 'The review could not be calculated.', 'YEAR_IN_REVIEW_FAILED');
    return response.result;
  } finally {
    signal.removeEventListener('abort', abort);
    // Also reap a child if writing/reading its pipe failed before normal exit.
    child.kill('SIGKILL');
    await child.exited;
  }
}

interface Waiter { resolve: (value: YearInReview) => void; reject: (error: unknown) => void; cleanup: () => void }
interface Job {
  key: string; input: ReviewReportInput; controller: AbortController; waiters: Set<Waiter>;
  timer: ReturnType<typeof setTimeout>; done: boolean;
}

/** Small separate reporting queue; duplicate requests share work, never the writer queue. */
export class YearInReviewReports {
  private readonly jobs = new Map<string, Job>();
  private readonly queue: Job[] = [];
  private readonly cache = new Map<string, { result: YearInReview; expiresAt: number }>();
  private active: Job | null = null;
  constructor(private readonly options: { run?: ReportRunner; timeoutMs?: number; cacheTtlMs?: number; maxPending?: number } = {}) {}
  get status() { return { running: !!this.active, queued: this.queue.length }; }

  request(input: ReviewReportInput, signal?: AbortSignal): Promise<YearInReview> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    const key = JSON.stringify([input.path, input.userId, input.year, input.timeZone, input.now]);
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return Promise.resolve(structuredClone(cached.result));
    this.cache.delete(key);
    let job = this.jobs.get(key);
    if (!job) {
      if (this.jobs.size >= (this.options.maxPending ?? 8)) return Promise.reject(new YearInReviewError('Other reviews are being prepared. Please try again shortly.', 'YEAR_IN_REVIEW_BUSY'));
      job = { key, input, controller: new AbortController(), waiters: new Set(), done: false, timer: undefined! };
      const created = job;
      created.timer = setTimeout(() => this.finish(created, undefined, new YearInReviewError('This history took too long to review. Please try again.', 'YEAR_IN_REVIEW_TIMEOUT')), this.options.timeoutMs ?? 120_000);
      this.jobs.set(key, created);
      this.queue.push(created);
    }
    const target = job;
    return new Promise((resolve, reject) => {
      const abort = () => {
        target.waiters.delete(waiter);
        waiter.cleanup();
        reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        if (!target.waiters.size) this.finish(target, undefined, new DOMException('Aborted', 'AbortError'));
      };
      const waiter: Waiter = { resolve, reject, cleanup: () => signal?.removeEventListener('abort', abort) };
      target.waiters.add(waiter);
      signal?.addEventListener('abort', abort, { once: true });
      this.pump();
    });
  }

  clear(): void {
    this.cache.clear();
    for (const job of [...this.jobs.values()]) this.finish(job, undefined, new DOMException('Database changed', 'AbortError'));
  }

  private finish(job: Job, result?: YearInReview, error?: unknown): void {
    if (job.done) return;
    job.done = true;
    clearTimeout(job.timer);
    if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
    const index = this.queue.indexOf(job);
    if (index >= 0) this.queue.splice(index, 1);
    if (result) {
      this.cache.set(job.key, { result, expiresAt: Date.now() + (this.options.cacheTtlMs ?? 30_000) });
      while (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value!);
    } else job.controller.abort(error);
    for (const waiter of job.waiters) {
      waiter.cleanup();
      if (result) waiter.resolve(structuredClone(result)); else waiter.reject(error);
    }
    job.waiters.clear();
  }

  private pump(): void {
    if (this.active) return;
    const job = this.queue.shift();
    if (!job) return;
    this.active = job;
    Promise.resolve().then(() => {
      job.controller.signal.throwIfAborted();
      return (this.options.run ?? runReviewReport)(job.input, job.controller.signal);
    }).then(result => this.finish(job, result), error => this.finish(job, undefined, error))
      .finally(() => { this.active = null; this.pump(); });
  }
}

const reports = new YearInReviewReports();
onDbReset(() => reports.clear());
process.once('exit', () => reports.clear());
export function getYearInReviewAsync(userId: string, year: number, timeZone: string, signal?: AbortSignal): Promise<YearInReview> {
  const db = getDb();
  const path = getDatabasePath();
  // Only in-memory unit fixtures use the local connection. File-backed
  // application databases always use the isolated, strictly read-only path.
  if (path === ':memory:') {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return Promise.resolve(getYearInReviewWithDb(db, userId, year, timeZone));
  }
  return reports.request({ path, userId, year, timeZone }, signal);
}
