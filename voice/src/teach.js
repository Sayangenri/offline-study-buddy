// Teach it back: the app names a topic, the student explains it aloud, and their own notes,
// hidden at first, fill in live with each thing they say.
import { isCovered, pickTopics, wordsSaid } from './recall.js';
import { element, progressBar, sourceName } from './quiz.js';

/** The notes as a page of hidden words. `update(transcript)` uncovers what has been said so far. */
function hiddenPage(topic) {
  const list = element('ol', 'page');
  const lines = topic.points.map((point) => {
    const line = element('li');
    const marks = new Map();
    for (const piece of point.text.split(/(\s+)/)) {
      if (!piece.trim()) {
        line.append(' ');
        continue;
      }
      const word = element('span', 'hid', piece);
      const meant = point.words.find((candidate) => wordsSaid(piece, [candidate]).has(candidate));
      if (meant) marks.set(meant, [...(marks.get(meant) ?? []), word]);
      line.append(word);
    }
    // A screen reader would otherwise read the answers out.
    line.setAttribute('aria-hidden', 'true');
    list.append(line);
    return { line, marks, point };
  });
  return {
    list,
    lines,
    update(transcript) {
      for (const { line, marks, point } of lines) {
        const said = wordsSaid(transcript, point.words);
        for (const word of said) for (const node of marks.get(word) ?? []) node.classList.add('said');
        if (isCovered(point, said)) line.dataset.result = 'right';
      }
    },
  };
}

/**
 * `say(text)` speaks, `hear(onText)` listens and resolves with everything heard, `check(point)` resolves with
 * the words of it that can be heard, and `turn` runs one step at a time.
 */
export function teachBack(passages, { add, follow, say, hear, check, turn, onPoint }) {
  const topics = pickTopics(passages);
  if (!topics.length) {
    add(element('p', 'turn assistant', 'These notes are too short to teach back. Add some more and try again.'));
    return;
  }
  const results = [];
  let covered = 0;
  let total = 0;

  const finish = () => {
    const card = element('div', 'card');
    const again = element('button', 'primary', 'Start again');
    again.addEventListener('click', () => {
      again.remove();
      teachBack(passages, { add, follow, say, hear, check, turn, onPoint });
    });
    card.append(progressBar(topics.length, results), element('p', 'score', `${covered} of ${total} points`), element('p', 'hint', 'Explained from memory, out loud.'), again);
    add(card);
  };

  const round = (index) => {
    const topic = topics[index];
    const card = element('div', 'card teach');
    const steps = progressBar(topics.length, results, index);
    const page = hiddenPage(topic);
    const heard = element('details', 'heard');
    const transcript = element('span');
    heard.append(element('summary', '', 'What I heard'), transcript);
    heard.hidden = true;
    const actions = element('div', 'actions');
    card.append(
      steps,
      element('p', 'hint', `Topic ${index + 1} of ${topics.length}. Explain it out loud:`),
      element('h3', '', topic.name),
      page.list,
      heard,
      actions,
    );
    add(card);

    const showResult = () => {
      const right = page.lines.filter(({ line }) => line.dataset.result === 'right').length;
      results[index] = right * 2 >= page.lines.length ? 'right' : 'wrong';
      steps.children[index].dataset.result = results[index];
      card.querySelector('.verdict').firstChild.textContent = `You said ${right} of ${page.lines.length} points. `;
      return right;
    };

    const button = (label, className, work) => {
      const node = element('button', className, label);
      node.addEventListener('click', work);
      return node;
    };

    const mark = () => {
      const verdict = element('p', 'verdict');
      verdict.append('', element('span', 'hint', `From ${sourceName(topic.passage)}`));
      actions.before(verdict);
      for (const { line } of page.lines) {
        line.removeAttribute('aria-hidden');
        if (line.dataset.result) continue;
        line.dataset.result = 'wrong';
        // Hearing is not perfect, so the student has the last word.
        line.append(' ', button('I said this', 'claim', (event) => {
          line.dataset.result = 'right';
          event.currentTarget.remove();
          showResult();
        }));
      }
      return showResult();
    };

    const next = () => {
      actions.remove();
      for (const claim of card.querySelectorAll('.claim')) claim.remove();
      covered += page.lines.filter(({ line }) => line.dataset.result === 'right').length;
      total += page.lines.length;
      if (index + 1 < topics.length) round(index + 1);
      else finish();
    };

    const attempt = () => turn(async (signal) => {
      actions.replaceChildren();
      await say(`Tell me what you remember about ${topic.name}.`);
      if (signal.aborted) return;
      heard.open = true;
      let count = 0;
      const text = await hear((words) => {
        heard.hidden = !words;
        transcript.textContent = words;
        page.update(words);
        const now = card.querySelectorAll('li[data-result]').length;
        if (now > count) onPoint();
        follow();
        count = now;
      });
      if (signal.aborted) return;
      if (!text) throw new Error('I didn’t hear anything. Check the microphone, then try again.');
      // Before calling a point missed, leave out the words the hearing model can't recognise.
      for (const { line, point } of page.lines) {
        if (line.dataset.result || !wordsSaid(text, point.words).size) continue;
        point.hearable ??= await check(point);
        if (signal.aborted) return;
      }
      page.update(text);
      heard.open = false;
      const right = mark();
      const missed = page.lines.filter(({ line }) => line.dataset.result === 'wrong').map(({ point }) => point.text);
      actions.append(button(index + 1 < topics.length ? 'Next topic' : 'See my score', 'primary', next));
      if (missed.length) actions.append(button('Try this again', 'quiet', () => {
        card.remove();
        round(index);
      }));
      follow();
      await say(missed.length ? `You got ${right} of ${page.lines.length}. You missed this. ${missed[0]}` : 'You got every point. Well done.');
    }).finally(() => {
      // Stopped early, or nothing was heard.
      if (!actions.childElementCount) actions.append(button('Try again', 'primary', attempt), button('Skip', 'quiet', () => { mark(); next(); }));
      follow();
    });
    attempt();
  };
  round(0);
}
