// Shows a quiz inside the conversation, one question at a time.
import { makeQuiz } from './notes.js';

export const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

/** One segment per question, coloured as they are answered. */
export function progressBar(size, results, now) {
  const bar = element('div', 'steps');
  bar.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < size; i += 1) {
    const step = element('i');
    step.dataset.result = results[i] ?? (i === now ? 'now' : '');
    bar.append(step);
  }
  return bar;
}

export const sourceName = ({ note, page }) => (page ? `${note}, page ${page}` : note);

/** `add` puts a node in the conversation. `onAnswer` is told whether each answer was right, and `onFinish` runs at the score. */
export function runQuiz(passages, { add, onAnswer, onFinish }) {
  const questions = makeQuiz(passages);
  if (!questions.length) {
    add(element('p', 'turn assistant', 'These notes are too short for a quiz. Add some more and try again.'));
    return;
  }
  const results = []; // right or wrong, in order
  const right = () => results.filter((result) => result === 'right').length;

  const progress = (now) => progressBar(questions.length, results, now);

  const finish = () => {
    const card = element('div', 'card');
    card.append(progress(), element('p', 'score', `${right()} of ${questions.length} right`));
    const again = element('button', 'primary', 'Try another quiz');
    again.addEventListener('click', () => {
      again.remove();
      runQuiz(passages, { add, onAnswer, onFinish });
    });
    card.append(again);
    add(card);
    onFinish();
  };

  const ask = (index) => {
    const question = questions[index];
    const card = element('div', 'card');
    const choices = element('div', 'choices');
    choices.toggleAttribute('data-short', question.choices.every((choice) => choice.length <= 14));
    const steps = progress(index);
    card.append(
      steps,
      element('p', 'hint', `Question ${index + 1} of ${questions.length}. Fill in the blank:`),
      element('p', 'question', question.text),
      choices,
    );
    for (const choice of question.choices) {
      const button = element('button', 'choice', choice);
      button.addEventListener('click', () => {
        const correct = choice === question.answer;
        results[index] = correct ? 'right' : 'wrong';
        steps.children[index].dataset.result = results[index];
        for (const other of choices.children) {
          other.disabled = true;
          if (other.textContent === question.answer) other.dataset.result = 'right';
        }
        if (!correct) button.dataset.result = 'wrong';
        onAnswer(correct);
        const verdict = element('p', 'verdict', correct ? 'Right. ' : `Not quite. It’s “${question.answer}”. `);
        verdict.append(element('span', 'hint', `From ${sourceName(question.passage)}`));
        const next = element('button', 'primary', index + 1 < questions.length ? 'Next question' : 'See your score');
        next.addEventListener('click', () => {
          next.remove();
          if (index + 1 < questions.length) ask(index + 1);
          else finish();
        });
        card.append(verdict, next);
        card.parentElement.scrollTop = card.parentElement.scrollHeight;
        next.focus({ preventScroll: true });
      });
      choices.append(button);
    }
    add(card);
  };
  ask(0);
}
