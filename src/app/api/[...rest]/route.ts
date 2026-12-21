/**
 * Any /api/* path no route handles: a JSON 404 for every method, so API clients never get the
 * HTML 404 page. Real routes are static folders beside this one; Next.js matches them first.
 */
const notFound = () => Response.json({ error: 'Not found.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });

export const GET = notFound;
export const HEAD = notFound;
export const POST = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
export const OPTIONS = notFound;
