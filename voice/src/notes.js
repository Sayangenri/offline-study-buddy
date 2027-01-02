// A student's notes: cut them into passages, find the right ones for a question, and make quizzes.
// None of this uses the AI model, so what it finds is always the notes' own words.

const PASSAGE_WORDS = 90;
const MIN_COVERAGE = 0.5; // how much of the question has to appear in a passage
const UNKNOWN_WORD = 0.7; // a question word the notes never use counts for less: it may just be phrased differently
export const STOP = new Set(`a about after all also an and any are as at be because been before being between both but by can could
  did do does during each every explain few for from get give had has have he her his how i if in into is it its just
  like make many may me mean means might more most much must my no not of off often on once one only or other our out over
  own please same she should so some such tell than that the their them then there these they this those through to too
  under until up use used uses using very was we were what when where which while who whom whose why will with would you
  your describe define definition happen happens work works called know notes example name say says come comes came go goes gone
  keep keeps kept find finds found located made give gives given take takes taken cause causes caused need needs needed
  become becomes show shows shown mention mentioned`.split(/\s+/));

export const wordsOf = (text) => text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[\p{L}\p{N}]+/gu) ?? [];

/** Rough word root, so "plants" finds "plant" and "releasing" finds "released". */
export function root(word) {
  if (word.length < 4 || /\d/.test(word)) return word;
  const cut = word.replace(/ies$/, 'y').replace(/(sses|shes|ches|xes)$/, (end) => end.slice(0, -2))
    .replace(/([^su])s$/, '$1').replace(/(ing|ed)$/, (end, _, at) => (at > 3 ? '' : end));
  return cut.length > 4 ? cut.replace(/e$/, '') : cut;
}
const termsOf = (text) => wordsOf(text).filter((word) => !STOP.has(word) && word.length > 1).map(root);

/** Drop page numbers, and headers or footers repeated on most pages. */
function dropRepeats(pages) {
  const shape = (line) => line.trim().toLowerCase().replace(/\d+/g, '#');
  const seen = new Map();
  for (const page of pages) for (const line of new Set(page.split('\n').map(shape))) seen.set(line, (seen.get(line) ?? 0) + 1);
  const isRepeat = (line) => /^(page )?#?$/.test(shape(line)) || (pages.length > 2 && seen.get(shape(line)) > pages.length * 0.6);
  return pages.map((page) => page.split('\n').filter((line) => !line.trim() || !isRepeat(line)).join('\n'));
}

/** Sentences, and headings or list items on lines of their own. */
export function sentencesOf(text) {
  return text.replace(/\r/g, '').replace(/-\n(?=\p{Ll})/gu, '')
    // A short line with no full stop before a capital letter is a heading.
    .replace(/^((?:\S+[ \t]+){0,6}\S*[^\s.!?,;:])[ \t]*\n(?=\s*[\p{Lu}\d])/gmu, '$1\n\n')
    .split(/\n\s*\n|\n(?=\s*(?:[-•*]|\d+[.)])\s)/)
    .flatMap((block) => block.replace(/\s+/g, ' ').split(/(?<=[.!?]["')]?)\s+(?=["'(]?[\p{Lu}\p{N}])/u))
    .map((sentence) => sentence.trim()).filter(Boolean);
}

/** `pages` is a list of page texts. Returns passages: { note, page, sentences, text }. */
export function cutPassages(note, pages) {
  const passages = [];
  dropRepeats(pages).forEach((text, index) => {
    let part = [];
    let size = 0;
    const finish = () => {
      if (part.length) passages.push({ note, page: pages.length > 1 ? index + 1 : null, sentences: part, text: part.join(' ') });
      part = [];
      size = 0;
    };
    for (const sentence of sentencesOf(text)) {
      // Text with no full stops can come as one huge "sentence".
      const words = sentence.split(' ');
      for (let i = 0; i < words.length; i += PASSAGE_WORDS) {
        const piece = words.slice(i, i + PASSAGE_WORDS);
        if (size && size + piece.length > PASSAGE_WORDS) finish();
        part.push(piece.join(' '));
        size += piece.length;
      }
    }
    finish();
  });
  return passages;
}

/**
 * Keyword search (BM25). Returns the best passages and the one sentence that fits best,
 * or no passages when the notes don't cover the question.
 */
export function search(passages, question, limit = 2) {
  const nothing = { passages: [], quote: null };
  const wanted = [...new Set(termsOf(question))];
  if (!wanted.length || !passages.length) return nothing;
  const capitals = new Set((question.match(/\b\p{Lu}{2,}\b/gu) ?? []).map((word) => root(word.toLowerCase()))); // CAM, DNA
  const bags = passages.map((passage) => termsOf(passage.text));
  const average = bags.reduce((sum, bag) => sum + bag.length, 0) / bags.length || 1;
  const rarity = new Map(wanted.map((term) => {
    const found = bags.filter((bag) => bag.includes(term)).length;
    return [term, Math.log(1 + (bags.length - found + 0.5) / (found + 0.5)) * (found ? 1 : UNKNOWN_WORD) * (capitals.has(term) ? 2 : 1)];
  }));
  const total = [...rarity.values()].reduce((sum, value) => sum + value, 0);
  const ranked = bags.map((bag, i) => {
    let score = 0;
    let covered = 0;
    for (const term of wanted) {
      const count = bag.filter((word) => word === term).length;
      if (!count) continue;
      covered += rarity.get(term);
      score += rarity.get(term) * (count * 2.2) / (count + 1.2 * (0.25 + 0.75 * bag.length / average));
    }
    return { passage: passages[i], score, coverage: covered / total };
  }).filter((hit) => hit.coverage >= MIN_COVERAGE).sort((a, b) => b.score - a.score);
  if (!ranked.length) return nothing;
  const found = ranked.filter((hit) => hit.score > ranked[0].score * 0.5).slice(0, limit).map((hit) => hit.passage);
  const lines = found.flatMap((passage) => passage.sentences.map((text, i) => {
    const next = passage.sentences[i + 1];
    const heading = !isFullSentence(text);
    const terms = termsOf(text);
    const first = terms.findIndex((term) => wanted.includes(term));
    const matched = wanted.reduce((sum, term) => sum + (terms.includes(term) ? rarity.get(term) : 0), 0);
    return {
      passage,
      // A heading or a very short sentence says little without the one after it.
      text: next && (heading || text.split(' ').length < 8) ? `${text}${/[.!?:]$/.test(text) ? '' : ':'} ${next}` : text,
      // A line that opens with the subject usually explains it. After that, prefer the one that says more.
      fit: first < 0 ? 0 : matched * (heading && !(next && isFullSentence(next)) ? 0.5 : 1) + 0.3 / (1 + first) + Math.min(terms.length, 20) / 1000,
    };
  }));
  const quote = lines.reduce((best, line) => (line.fit > best.fit ? line : best));
  return { passages: found, quote };
}

/** Words that matter in these notes, most important first: { term, count }. */
export function keyTerms(passages) {
  const counts = new Map();
  for (const { text } of passages) {
    for (const match of text.matchAll(/\p{L}[\p{L}\p{N}]{3,}(?:-\p{L}+)*/gu)) {
      const word = match[0];
      const key = word.toLowerCase();
      if (STOP.has(key) || /(ly|ing|ed)$/.test(key)) continue;
      const entry = counts.get(key) ?? { term: word, count: 0 };
      // "Plants" at the start of a sentence is the same word as "plants".
      if (word === key) entry.term = word;
      entry.count += 1;
      counts.set(key, entry);
    }
  }
  const weight = ({ term, count }) => Math.min(count, 6) * Math.min(term.length, 12) * (/^\p{Ll}/u.test(term) ? 1 : 1.3);
  return [...counts.values()].filter(({ count }) => count > 1).sort((a, b) => weight(b) - weight(a));
}

const isFullSentence = (text) => {
  const length = text.split(' ').length;
  return length >= 7 && length <= 32 && /[.!]$/.test(text);
};

/** The sentences that carry the most key words, in the order the notes give them: { text, passage }. */
export function keyPoints(passages, size = 5) {
  const weights = new Map(keyTerms(passages).slice(0, 30).map(({ term }, i) => [root(term.toLowerCase()), 1 / (i + 4)]));
  const sentences = passages.flatMap((passage) => passage.sentences.filter(isFullSentence).map((text) => ({ text, passage })));
  const covered = new Map();
  const picked = new Set();
  while (picked.size < Math.min(size, sentences.length)) {
    // A word already covered counts for less, so the points don't all say the same thing.
    const score = ({ text }) => [...new Set(termsOf(text))]
      .reduce((sum, term) => sum + (weights.get(term) ?? 0) / (1 + 2 * (covered.get(term) ?? 0)), 0);
    const best = sentences.filter((item) => !picked.has(item)).reduce((a, b) => (score(b) > score(a) ? b : a));
    picked.add(best);
    for (const term of new Set(termsOf(best.text))) covered.set(term, (covered.get(term) ?? 0) + 1);
  }
  return sentences.filter((item) => picked.has(item));
}

const shuffle = (list, random) => {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};

/** Fill-in-the-blank questions cut from the notes' own sentences, so the right answer is always what the notes say. */
export function makeQuiz(passages, size = 5, random = Math.random) {
  const terms = keyTerms(passages).slice(0, 60).map(({ term }) => term);
  const questions = [];
  const used = new Set();
  const sentences = shuffle(passages.flatMap((passage) => passage.sentences.map((text) => ({ text, passage }))), random);
  for (const { text, passage } of sentences) {
    if (questions.length === size) break;
    if (!isFullSentence(text)) continue;
    const roots = wordsOf(text).map(root);
    const inText = new Set(roots);
    const once = (term) => roots.filter((word) => word === root(term.toLowerCase())).length <= 1;
    const answer = terms.find((term) => once(term) && !used.has(root(term.toLowerCase())) && new RegExp(`(?<![\\p{L}-])${term}(?![\\p{L}-])`, 'u').test(text));
    if (!answer) continue;
    // Wrong choices: other key words, not in this sentence, singular or plural like the answer.
    const plural = (word) => /[^s]s$/.test(word);
    const others = terms.filter((term) => !inText.has(root(term.toLowerCase())) && root(term.toLowerCase()) !== root(answer.toLowerCase()));
    const alike = others.filter((term) => plural(term) === plural(answer));
    const wrong = shuffle(alike.length >= 3 ? alike.slice(0, 14) : others.slice(0, 14), random).slice(0, 3);
    if (wrong.length < 3) continue;
    used.add(root(answer.toLowerCase()));
    questions.push({
      text: text.replace(new RegExp(`(?<![\\p{L}-])${answer}(?![\\p{L}-])`, 'gu'), '_____'),
      answer, full: text, passage, choices: shuffle([answer, ...wrong], random),
    });
  }
  return questions;
}
