// node test.mjs: checks the two bits of plain text logic, straight from the source file.
import assert from 'node:assert/strict';
import fs from 'node:fs';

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
console.log('ok');
