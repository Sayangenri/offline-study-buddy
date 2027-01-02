// The app's only server code: a few running totals. It is sent numbers, never questions, answers or notes.
// Uses the Redis database connected to the Vercel project, through its web address.
const NAMES = ['downloads', 'installs', 'voice', 'chat', 'study', 'quizzes'];
const MOST_AT_ONCE = 200; // a phone that was offline for weeks sends its counts in several goes
const KEY = 'stats';

const reply = (body, status = 200, cache = 'no-store') => Response.json(body, { status, headers: { 'Cache-Control': cache } });

async function redis(commands) {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const response = await fetch(`${url}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(5000),
  });
  const results = response.ok ? await response.json() : [];
  if (!results.length || results.some(({ error }) => error)) throw new Error(`The database answered ${response.status}`);
  return results.map(({ result }) => result);
}

async function run(commands) {
  try {
    return await redis(commands);
  } catch (error) {
    console.error(error);
    return null;
  }
}

export async function GET() {
  const results = await run([['HMGET', KEY, ...NAMES]]);
  if (!results) return reply({ error: 'Totals are not available' }, 503);
  return reply(Object.fromEntries(NAMES.map((name, i) => [name, Number(results[0][i]) || 0])), 200, 'public, max-age=0, s-maxage=15');
}

export async function POST(request) {
  // Other websites can't add to the totals from a visitor's browser.
  if (!['same-origin', null].includes(request.headers.get('sec-fetch-site'))) return reply({ error: 'Not allowed' }, 403);
  const counts = await request.json().catch(() => null);
  const entries = counts && typeof counts === 'object' ? Object.entries(counts) : [];
  const valid = entries.length > 0 && entries.every(([name, n]) => NAMES.includes(name) && Number.isInteger(n) && n > 0 && n <= MOST_AT_ONCE);
  if (!valid) return reply({ error: 'Not a valid count' }, 400);
  const results = await run(entries.map(([name, n]) => ['HINCRBY', KEY, name, n]));
  return results ? reply({ ok: true }) : reply({ error: 'Totals are not available' }, 503);
}
