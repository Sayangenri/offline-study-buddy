// Teach it back: choose topics from the notes, and work out which points the student said.
// The notes decide what counts, never the AI model, so a right answer is always what the notes say.
import { keyPoints, keyTerms, root, STOP, wordsOf } from './notes.js';

const MAX_POINTS = 4;
const ENOUGH = 0.4; // share of a point's words that has to be said

// Words too general to be a topic.
const VAGUE = new Set('one two three four five six seven eight nine ten first second third step steps part parts process number numbers people thing things type types kind example way ways'.split(' '));

/** Words of a sentence that carry its meaning. Figures are left out: speech writes "1789" in many ways. */
const meaning = (text, topic) => {
  const given = new Set(wordsOf(topic).map(root));
  const words = wordsOf(text).filter((word) => word.length > 2 && !STOP.has(word) && !/\d/.test(word) && !given.has(root(word)));
  return [...new Map(words.map((word) => [root(word), word])).values()];
};

/** Names a passage could go by, best first: words and word pairs it uses more than the rest of the notes do. */
function namesFor(passage, passages, terms) {
  const pairs = new Set();
  for (const sentence of passage.sentences) {
    for (const [, first, second] of sentence.matchAll(/(?=(?<![\p{L}-])(\p{L}[\p{L}-]{2,})\s(\p{L}[\p{L}-]{2,}|[IVX]+)(?![\p{L}-]))/gu)) {
      if (![first, second].some((word) => STOP.has(word.toLowerCase())) && !/(ly|ed|es)$/.test(first)) pairs.add(`${first} ${second}`);
    }
  }
  const times = (text, name) => text.toLowerCase().split(new RegExp(`(?<![\\p{L}-])${name.toLowerCase()}(?![\\p{L}-])`, 'u')).length - 1;
  return [...pairs, ...terms].map((name) => {
    const here = times(passage.text, name);
    const places = passages.filter(({ text }) => times(text, name)).length;
    const opens = passage.sentences.some((text) => new RegExp(`^(the |a |an )?${name}(?![\\p{L}-])`, 'iu').test(text));
    return { name, here, score: here * Math.log(1 + passages.length / places) * (name.includes(' ') ? 1.4 : 1) * (opens ? 2 : 1) };
  }).filter(({ name, here }) => here > (name.includes(' ') ? 1 : 0)).sort((a, b) => b.score - a.score).map(({ name }) => name);
}

const isHeading = (text) => !/[.!?;,]$/.test(text) && text.split(' ').length <= 7 && /\p{L}{3}/u.test(text);
const plain = (heading) => heading.replace(/^[\d.)\s]+|:$/g, '');

/** The notes cut at their headings: { name, passage, sentences }. */
function sectionsOf(passages) {
  const sections = [];
  let afterHeading = false;
  for (const passage of passages) {
    for (const text of passage.sentences) {
      if (isHeading(text)) {
        // "The chloroplast", then "Structure" right under it: the first one says what it is about.
        if (!afterHeading) sections.push({ name: plain(text), passage, sentences: [] });
        afterHeading = true;
      } else {
        const open = sections.at(-1);
        if (open?.passage.note === passage.note) open.sentences.push(text);
        afterHeading = false;
      }
    }
  }
  return sections;
}

/** Topics to explain: { name, passage, points: [{ text, words }] }, in the order the notes give them. */
export function pickTopics(passages, size = 3) {
  const terms = keyTerms(passages).map(({ term }) => term).filter((term) => !VAGUE.has(term.toLowerCase()));
  const used = new Set();
  const topics = [];
  const addTopic = (names, passage, sentences) => {
    const name = names.find((option) => !used.has(option.toLowerCase()));
    if (!name) return;
    const points = keyPoints([{ sentences: sentences.filter((text) => !/[=→]|->/.test(text)), text: sentences.join(' ') }], MAX_POINTS)
      .map(({ text }) => ({ text, words: meaning(text, name) }))
      .filter(({ words }) => words.length >= 3);
    if (points.length < 2) return;
    used.add(name.toLowerCase());
    topics.push({ name, passage, points });
  };
  for (const { name, passage, sentences } of sectionsOf(passages)) addTopic([name], passage, sentences);
  // Notes with few headings: name each passage by what it talks about most.
  if (topics.length < size) {
    topics.length = 0;
    used.clear();
    for (const passage of passages) addTopic(namesFor(passage, passages, terms), passage, passage.sentences);
  }
  // Spread the choice over the whole of the notes.
  const step = Math.max(1, topics.length / size);
  return Array.from({ length: Math.min(size, topics.length) }, (_, i) => topics[Math.floor(i * step)]);
}

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** Which of `words` were said. Speech can split a word ("photo system") or get a letter or two wrong. */
export function wordsSaid(transcript, words) {
  const spoken = wordsOf(transcript);
  const roots = new Set(spoken.map(root));
  const joined = [1, 2, 3].flatMap((size) => spoken.slice(0, spoken.length - size + 1).map((_, i) => spoken.slice(i, i + size).join('')));
  return new Set(words.filter((word) => roots.has(root(word)) || joined.some((heard) => {
    if (heard === word) return true;
    return word.length >= 6 && heard[0] === word[0] && Math.abs(heard.length - word.length) <= 2
      && distance(heard, word) <= (word.length >= 9 ? 2 : 1);
  })));
}

/** `hearable` is the words the hearing model can recognise. Nobody is marked down for the others. */
export function isCovered(point, said) {
  const fair = point.hearable?.length >= 2 ? point.hearable : point.words;
  const got = point.words.filter((word) => said.has(word)).length;
  return got >= Math.max(2, Math.ceil(fair.length * ENOUGH));
}
