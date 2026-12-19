import { Database } from 'bun:sqlite';
// A long native SELECT reproduces the reported queue starvation deterministically.
const input = JSON.parse(await Bun.stdin.text());
const db = new Database(input.path, { readonly: true });
await Bun.write(`${input.path}.review-started`, 'ready');
db.query('WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x + 1 FROM n WHERE x < 1000000000) SELECT sum(x) FROM n').get();
db.close();
