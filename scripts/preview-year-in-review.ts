import { buildReviewPreview } from './e2e-diagnostics/year-in-review-fixture.mjs';
const { html, css, js } = await buildReviewPreview();
const year = new Date().getFullYear();
const server = Bun.serve({
  hostname: '127.0.0.1', port: Number(process.env.REVIEW_PREVIEW_PORT || 5174),
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/review.js') return new Response(js, { headers: { 'Content-Type': 'text/javascript' } });
    if (path === '/review.css') return new Response(css, { headers: { 'Content-Type': 'text/css' } });
    if (path === '/api/v1/year-in-review') return Response.json({ year, availableYears: [year, year - 1], messages: 0 });
    return new Response(html, { headers: { 'Content-Type': 'text/html' } });
  },
});
console.log(`Year in Review demo: ${server.url}`);
