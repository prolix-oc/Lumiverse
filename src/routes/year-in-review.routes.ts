import { Hono } from "hono";
import { getYearInReviewAsync, YearInReviewError } from '../services/year-in-review.service';

const app = new Hono();
app.get('/', async (c) => {
  const timeZone = c.req.query('timeZone') || 'UTC';
  let currentYear: number;
  try { currentYear = Number(new Intl.DateTimeFormat('en', { timeZone, year: 'numeric' }).format(new Date())); }
  catch { return c.json({ error: 'Invalid time zone' }, 400); }
  const rawYear = c.req.query('year');
  const year = rawYear === undefined ? currentYear : Number(rawYear);
  if (!Number.isInteger(year) || year < 1970 || year > currentYear) return c.json({ error: 'Invalid review year' }, 400);
  c.header('Cache-Control', 'private, no-store');
  try { return c.json(await getYearInReviewAsync(c.get('userId'), year, timeZone, c.req.raw.signal)); }
  catch (error) {
    if (c.req.raw.signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof YearInReviewError) {
      c.header('Retry-After', '10');
      return c.json({ error: error.message, code: error.code }, 503);
    }
    throw error;
  }
});
export { app as yearInReviewRoutes };
