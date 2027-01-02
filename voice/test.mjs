// node test.mjs: checks the plain text logic: live-fact rule, sentence cutting, note search and quizzes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isCovered, pickTopics, wordsSaid } from './src/recall.js';
import { cutPassages, keyPoints, makeQuiz, search } from './src/notes.js';

const source = fs.readFileSync(new URL('./src/assistant.js', import.meta.url), 'utf8');
const pick = (from, to) => source.slice(source.indexOf(from), source.indexOf(to)).replaceAll('export ', '');
const { needsInternet, takeSentences } = new Function(`
  ${pick('const LIVE_FACTS', 'function style')}
  ${pick('export function takeSentences', 'const speakable')}
  return { needsInternet, takeSentences };
`)();

for (const q of ['What is the weather today?', "What's the weather like?", 'Who won the cricket match yesterday?', 'What time is it?',
  'What is the price of gold today?', "What's today's news?", "What's the date?"]) assert.equal(needsInternet(q), true, q);
for (const q of ['Why is the sky blue?', 'How does weather form?', 'What is a cricket match?', 'How does electric current flow?',
  'Give me one tip for today.', 'What is a price index?']) assert.equal(needsInternet(q), false, q);

assert.deepEqual(takeSentences('Hello there. How are', true), { pieces: ['Hello there.'], rest: 'How are' });
assert.deepEqual(takeSentences('Plants use sunlight and water, which they', true), { pieces: ['Plants use sunlight and water,'], rest: 'which they' });
assert.deepEqual(takeSentences('Plants use sunlight and water, which they', false), { pieces: [], rest: 'Plants use sunlight and water, which they' });
assert.deepEqual(takeSentences('It is 3.5 metres', false), { pieces: [], rest: 'It is 3.5 metres' });

const pages = [
  'Biology notes\nPage 1\nPlant cells\nPlant cells have a rigid wall made of cellulose. The nucleus of the cells holds the DNA. Chloroplasts in plant cells capture light.',
  'Biology notes\nPage 2\nEnergy\nMitochondria release energy from glucose in all cells. Chloroplasts store light energy as glucose. Cellulose and glucose are both carbohydrates.',
  'Biology notes\nPage 3\nTransport\nThe xylem carries water from the roots to the leaves. The phloem carries glucose away from the leaves. Roots take in water by osmosis.',
];
const passages = cutPassages('Biology', pages);
assert.ok(!passages.some(({ text }) => /Biology notes|Page \d/.test(text)), 'repeated headers are dropped');
assert.match(search(passages, 'What does the xylem do?').quote.text, /^The xylem carries water/);
assert.equal(search(passages, 'What does the xylem do?').quote.passage.page, 3);
assert.match(search(passages, 'where is dna kept').quote.text, /nucleus/);
for (const q of ['Who won the world cup?', 'What is the capital of France?', 'why', '']) assert.equal(search(passages, q).quote, null, q);
const quiz = makeQuiz(passages);
assert.ok(quiz.length >= 3);
for (const { text, answer, full, choices } of quiz) {
  assert.equal(text.replace('_____', answer), full);
  assert.equal(new Set(choices).size, 4);
  assert.ok(choices.includes(answer));
}
assert.ok(keyPoints(passages).every(({ text }) => pages.join(' ').includes(text)), 'key points are the notes\u2019 own words');
assert.deepEqual([makeQuiz([]), keyPoints([]), cutPassages('x', [''])], [[], [], []]);

// The totals: only known names and sensible numbers reach the database, and never from another website.
const { GET, POST } = await import('./api/stats.js');
const post = (body, headers = {}) => POST(new Request('http://x/api/stats', { method: 'POST', body: JSON.stringify(body), headers }));
for (const name of ['KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL']) delete process.env[name];
assert.equal((await GET()).status, 503, 'no database connected');
const store = {};
globalThis.fetch = async (url, { body }) => Response.json(JSON.parse(body).map(([command, , ...rest]) => {
  if (command === 'HMGET') return { result: rest.map((name) => store[name] ?? null) };
  store[rest[0]] = String(Number(store[rest[0]] ?? 0) + rest[1]);
  return { result: Number(store[rest[0]]) };
}));
Object.assign(process.env, { KV_REST_API_URL: 'http://db', KV_REST_API_TOKEN: 't' });
for (const bad of [{}, null, [], { hacks: 1 }, { chat: -1 }, { chat: 1.5 }, { chat: '1' }, { chat: 201 }]) assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
assert.equal((await post({ chat: 1 }, { 'sec-fetch-site': 'cross-site' })).status, 403);
assert.equal((await post({ downloads: 1, chat: 3 })).status, 200);
assert.equal((await post({ chat: 2 }, { 'sec-fetch-site': 'same-origin' })).status, 200);
assert.deepEqual(await (await GET()).json(), { downloads: 1, installs: 0, voice: 0, chat: 5, study: 0, quizzes: 0 });
const topics = pickTopics(passages);
assert.ok(topics.length >= 2 && topics.every(({ name, points }) => name && points.length >= 2));
for (const { points } of topics) for (const point of points) {
  assert.ok(isCovered(point, wordsSaid(point.text, point.words)), 'saying the whole line covers it');
  assert.ok(!isCovered(point, wordsSaid('I really do not remember anything about this topic', point.words)));
}
assert.deepEqual([...wordsSaid('the photo system and the enzime', ['photosystem', 'enzyme', 'oxygen'])], ['photosystem', 'enzyme']);
assert.deepEqual([...wordsSaid('the cat sat on a mat', ['chloroplasts', 'water', 'map'])], []);

console.log('ok');
