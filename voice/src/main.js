import {
  DOWNLOAD_BYTES, answer, engineInfo, listen, listenLive, loadModels, onCall, startEngines, synthesize, transcribe, voiceLevel,
} from './assistant.js';
import { runBenchmark } from './benchmark.js';
import { addNote, allNotes, allPassages, openLibrary, readFile, removeNote } from './library.js';
import { flyPlane, revealWords } from './motion.js';
import { keyPoints, keyTerms, search } from './notes.js';
import { runQuiz, sourceName } from './quiz.js';
import { wordsSaid } from './recall.js';
import { count, countDownload, everyone, send, setSharing, sharing, waiting } from './stats.js';
import { createString } from './string.js';
import { teachBack } from './teach.js';

const $ = (id) => document.getElementById(id);
const SAMPLES = ['Why is the sky blue?', 'What is the capital of Japan?', 'Give me one tip to sleep better.'];

// ?engine=cpu turns the GPU off, and ?minutes=1 shortens the battery test.
const options = new URLSearchParams(location.search);
const acceleration = options.get('engine') === 'cpu' ? 'cpu' : 'auto';

const string = createString($('string'));
const minutes = Number(options.get('minutes')) || 10;

const TABS = {
  voice: { idle: 'Tap to talk', title: 'Ask me something out loud' },
  chat: { idle: 'Type a question', title: 'Ask me anything' },
  study: { idle: 'Ask about your notes' },
};
const NOT_IN_NOTES = 'I couldn’t find that in your notes. Try other words, or ask it in Chat.';

// In tests the model got amounts wrong even with the right line in front of it, so the notes answer these alone.
const ASKS_AMOUNT = /\b(how (many|much|long|far|old|fast|big|hot|cold|often)|what (year|date|number|percent(age)?)|when (was|were|did|is))\b/i;

let tab = 'voice';
const history = []; // voice and chat are one conversation
let lastStudyQuestion = '';
let ready = false;
let micLevel = 0;
let running = Promise.resolve(); // settles when the turn in progress has ended
let current = null; // { stop, cancel } while listening, thinking or speaking

// ---------- Small screen helpers ----------

/** One of: setup, progress, talk, failed. */
function show(screen) {
  document.body.dataset.screen = screen;
  $('setup').hidden = screen !== 'setup';
  $('progress').hidden = screen !== 'progress';
  $('talk').hidden = screen !== 'talk';
  paintBrowserBar();
}

/** The phone's own bar takes the colour of the page. */
function paintBrowserBar() {
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.body).getPropertyValue('--ground').trim();
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paintBrowserBar);

function updateBadge() {
  const offline = !navigator.onLine;
  $('badge').dataset.state = ready ? 'ready' : 'wait';
  if (ready) $('badge').textContent = offline ? 'Working with no internet' : 'Running on this device';
  else $('badge').textContent = offline ? 'No internet' : 'Setting up';
}

function showError(error) {
  const text = typeof error === 'string' ? error : error?.message ?? String(error);
  $('error').textContent = text;
  $('error').hidden = !text;
}

function setMode(mode, status = TABS[tab].idle) {
  if (mode) $('mic').dataset.busy = mode;
  else delete $('mic').dataset.busy;
  $('mic').setAttribute('aria-label', mode ? 'Stop' : 'Talk');
  $('status').textContent = status;
  $('text').placeholder = status;
  updateSend();
  // The string stays still during the speed test, so drawing it doesn't use up battery.
  if (mode === 'listening') string.setMode(mode, () => micLevel);
  else if (mode === 'speaking') string.setMode(mode, voiceLevel);
  else string.setMode(mode === 'thinking' ? mode : 'rest');
  $('bench-start').textContent = mode === 'testing' ? 'Stop test' : `Start ${minutes}-minute test`;
  $('bench-start').disabled = Boolean(mode) && mode !== 'testing';
  for (const button of document.querySelectorAll('#samples button, #study-samples button, #teach')) button.disabled = Boolean(mode);
}

/** One button next to the text box: talk when it is empty, send when it isn't, stop while busy. */
function updateSend() {
  const busy = $('mic').dataset.busy;
  const does = busy ? 'stop' : $('text').value.trim() ? 'send' : 'talk';
  $('send').dataset.does = does;
  $('send').dataset.busy = busy ?? '';
  $('send').setAttribute('aria-label', { stop: 'Stop', send: 'Send', talk: 'Talk' }[does]);
}

/** Keep the newest words in view. */
function followChat(thread) {
  const started = thread.querySelector('.turn, .card, figure');
  thread.scrollTop = started ? thread.scrollHeight : 0;
}

function addToThread(thread, node) {
  for (const empty of thread.querySelectorAll('.empty')) empty.hidden = true;
  thread.append(node);
  followChat(thread);
}

function addTurn(thread, who, text = '') {
  const turn = document.createElement('p');
  turn.className = `turn ${who}`;
  turn.textContent = text;
  addToThread(thread, turn);
  return turn;
}

function showNumbers({ firstWordMs, tokens, tokensPerSecond }) {
  if (firstWordMs !== null) $('first-word').textContent = `${(firstWordMs / 1000).toFixed(1)} s`;
  if (tokens >= 5) $('speed').textContent = tokensPerSecond.toFixed(0); // too few tokens to time otherwise
}

// ---------- One conversation turn ----------

/** Speak and it speaks back. Type and it writes back, except in the voice tab. */
async function reply(question, startedAt, controller, spoken = false) {
  const kind = tab;
  const thread = kind === 'study' ? $('study-chat') : $('chat');
  count(kind);
  addTurn(thread, 'user', question);
  const more = {};
  if (kind === 'study') {
    let found = search(allPassages(), question);
    // "Why is that?" only makes sense together with the question before it.
    if (!found.quote && question.split(' ').length < 6) found = search(allPassages(), `${lastStudyQuestion} ${question}`);
    if (found.quote) {
      more.notes = found.passages.map((passage) => passage.text).join('\n\n');
      lastStudyQuestion = question;
      addToThread(thread, noteQuote(found.quote, 'Your notes say'));
      if (ASKS_AMOUNT.test(question)) {
        if (spoken) {
          await answer(question, [], {
            startedAt, signal: controller.signal, fixed: found.quote.text, onText() {}, onSpeaking: () => setMode('speaking', 'Speaking. Tap to stop'),
          });
        }
        return;
      }
    } else more.fixed = NOT_IN_NOTES;
  }
  const reveal = revealWords(addTurn(thread, more.notes ? 'assistant explained' : 'assistant'));
  setMode('thinking', 'Thinking…');
  const result = await answer(question, kind === 'study' ? [] : history, {
    kind: kind === 'voice' ? undefined : kind,
    aloud: spoken || kind === 'voice',
    ...more,
    startedAt,
    signal: controller.signal,
    onText: (text) => {
      reveal(text);
      followChat(thread);
    },
    onSpeaking: () => setMode('speaking', 'Speaking. Tap to stop'),
  });
  if (result.text && kind !== 'study') history.push({ role: 'user', content: question }, { role: 'assistant', content: result.text });
  showNumbers(result);
}

function highlight(text) {
  const mark = document.createElement('mark');
  mark.textContent = text;
  return mark;
}

function noteQuote({ text, passage }, lead) {
  const figure = document.createElement('figure');
  const quote = document.createElement('blockquote');
  const caption = document.createElement('figcaption');
  if (lead) quote.append(highlight(text));
  else quote.textContent = text;
  caption.textContent = lead ? `${lead} (${sourceName(passage)})` : sourceName(passage);
  figure.append(caption, quote);
  if (lead && passage.text !== text) {
    const more = document.createElement('details');
    const label = document.createElement('summary');
    label.textContent = 'Show the lines around it';
    const [before, after] = passage.text.split(text);
    more.append(label, ...(after === undefined ? [passage.text] : [before, highlight(text), after]));
    figure.append(more);
  }
  return figure;
}

/** Run one turn and always hand the microphone button back. */
function turn(work) {
  running = takeTurn(work);
  return running;
}

async function takeTurn(work) {
  const controller = new AbortController();
  current = { stop: () => controller.abort(), cancel: () => controller.abort() };
  showError('');
  let status;
  try {
    status = await work(controller);
  } catch (error) {
    console.error(error);
    showError(error?.name === 'NotAllowedError'
      ? 'Microphone access is blocked. Allow it in the browser’s site settings, then try again.'
      : error);
  } finally {
    current = null;
    setMode(null, status);
  }
}

const talk = () => turn(async (controller) => {
  micLevel = 0;
  setMode('listening', 'Starting the microphone…');
  const session = await listen((level) => { micLevel = level; });
  if (controller.signal.aborted) session.stop();
  current = { stop: session.stop, cancel: () => { controller.abort(); session.stop(); } };
  setMode('listening', 'Listening…');
  const { samples, sampleRate, spoke, endedAt } = await session.recording;
  if (controller.signal.aborted) return undefined;
  if (!spoke) return 'I didn’t hear anything. Tap to try again';
  current = { stop: () => controller.abort(), cancel: () => controller.abort() };
  setMode('thinking', 'Understanding…');
  const question = await transcribe(samples, sampleRate);
  if (controller.signal.aborted) return undefined;
  if (!question) return 'I couldn’t make that out. Tap to try again';
  await reply(question, endedAt, controller, true);
  return undefined;
});

$('mic').addEventListener('click', () => {
  string.pluck(0.5, 0.6);
  if (current) current.stop();
  else talk();
});

const ask = (question) => turn((controller) => reply(question, performance.now(), controller));

function questionButton(question) {
  const button = document.createElement('button');
  button.textContent = question;
  button.addEventListener('click', () => { if (!current) ask(question); });
  return button;
}
$('samples').append(...SAMPLES.map(questionButton));

// ---------- Typing ----------

function fitText() {
  $('text').style.height = 'auto';
  $('text').style.height = `${$('text').scrollHeight}px`;
  updateSend();
}
$('text').addEventListener('input', fitText);
$('text').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  if (!current && $('text').value.trim()) $('composer').requestSubmit();
});
$('composer').addEventListener('submit', (event) => {
  event.preventDefault();
  string.pluck(0.9, 0.6);
  if (current) {
    current.stop();
    return;
  }
  const question = $('text').value.trim();
  if (tab === 'study' && !allNotes().length) {
    showError('Add some notes first, or try the sample notes.');
    return;
  }
  if (!question) {
    talk();
    return;
  }
  $('text').value = '';
  fitText();
  ask(question);
});

// ---------- Voice, Chat and Study tabs ----------

function openTab(name) {
  if (name !== tab) current?.cancel();
  tab = name;
  document.body.dataset.tab = name;
  paintBrowserBar();
  for (const button of $('tabs').children) {
    if (button.dataset.tab === name) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
  $('chat').hidden = name === 'study';
  $('study').hidden = name !== 'study';
  if (TABS[name].title) $('empty-title').textContent = TABS[name].title;
  showError('');
  if (!current) setMode(null);
  followChat(name === 'study' ? $('study-chat') : $('chat'));
  localStorage.setItem('tab', name);
}
$('tabs').addEventListener('click', (event) => {
  const name = event.target.closest('button')?.dataset.tab;
  if (!name || name === tab) return;
  openTab(name);
  string.pluck({ voice: 0.17, chat: 0.5, study: 0.83 }[name], 0.8);
});

// ---------- Studying ----------

function showNotes() {
  const notes = allNotes();
  $('study-bar').hidden = !notes.length;
  $('notes-count').textContent = `Notes (${notes.length})`;
  const started = $('study-chat').querySelector('.turn, .card, figure');
  $('study-start').hidden = Boolean(notes.length || started);
  $('study-empty').hidden = Boolean(!notes.length || started);
  $('study-samples').replaceChildren(
    ...keyTerms(allPassages()).filter(({ term }) => !term.includes('-')).slice(0, 3).map(({ term }) => questionButton(`Tell me about ${term}`)),
  );
  $('notes-list').replaceChildren(...notes.map(({ id, name, pages }) => {
    const item = document.createElement('li');
    const label = document.createElement('span');
    const remove = document.createElement('button');
    label.textContent = pages.length > 1 ? `${name} (${pages.length} pages)` : name;
    remove.className = 'quiet';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${name}`);
    remove.addEventListener('click', async () => {
      await removeNote(id);
      showNotes();
      if (!allNotes().length) $('notes').close();
    });
    item.append(label, remove);
    return item;
  }));
}

async function addFiles(files) {
  $('notes').close();
  showError('');
  string.setMode('thinking');
  try {
    for (const file of files) {
      $('text').placeholder = `Reading ${file.name}…`;
      const pages = await readFile(file, (page, total) => {
        $('text').placeholder = `Reading page ${page} of ${total}…`;
      });
      await addNote(file.name.replace(/\.\w+$/, ''), pages);
      string.pluck(0.5, 1);
    }
  } catch (error) {
    console.error(error);
    showError(error);
  }
  if (!current) setMode(null);
  showNotes();
}

for (const button of document.querySelectorAll('.add-file')) button.addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async () => {
  const files = [...$('file').files];
  $('file').value = '';
  if (files.length) await addFiles(files);
});
// On a laptop, a file can be dropped anywhere on the page.
addEventListener('dragover', (event) => event.preventDefault());
addEventListener('drop', (event) => {
  event.preventDefault();
  if (!ready || !event.dataTransfer.files.length) return;
  openTab('study');
  addFiles([...event.dataTransfer.files]);
});
$('sample-notes').addEventListener('click', async () => {
  const name = 'photosynthesis-notes.pdf';
  const response = await fetch(`/sample/${name}`);
  await addFiles([new File([await response.blob()], name, { type: 'application/pdf' })]);
});
$('notes-open').addEventListener('click', () => {
  $('paste-form').hidden = true;
  $('notes').showModal();
});
for (const button of document.querySelectorAll('.paste')) {
  button.addEventListener('click', () => {
    $('paste-form').hidden = false;
    if (!$('notes').open) $('notes').showModal();
    $('paste-name').focus();
  });
}
$('paste-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('notes').close();
  try {
    await addNote($('paste-name').value.trim() || `Notes ${allNotes().length + 1}`, [$('paste-text').value]);
    $('paste-form').reset();
  } catch (error) {
    showError(error);
  }
  showNotes();
});
$('quiz').addEventListener('click', () => runQuiz(allPassages(), {
  add: (node) => addToThread($('study-chat'), node),
  onAnswer: (right) => string.pluck(0.5, right ? 1.4 : 0.3),
  onFinish: () => count('quizzes'),
}));

/** Speak a ready-made line, moving the string with the voice. */
const sayLine = (signal) => (text) => answer(text, [], {
  startedAt: performance.now(), signal, fixed: text, onText() {}, onSpeaking: () => setMode('speaking', 'Speaking. Tap to stop'),
});

$('teach').addEventListener('click', () => {
  if (current) return;
  let controller;
  // A new step cuts off whatever the app is still saying about the last one.
  const next = async (work) => {
    current?.cancel();
    await running;
    return turn(work);
  };
  teachBack(allPassages(), {
    add: (node) => addToThread($('study-chat'), node),
    follow: () => followChat($('study-chat')),
    turn: (work) => next(async (own) => {
      controller = own;
      document.body.dataset.teach = '';
      try {
        setMode('thinking', 'Getting the topic ready…');
        await work(own.signal);
      } finally {
        delete document.body.dataset.teach;
      }
    }),
    say: (text) => sayLine(controller.signal)(text),
    hear: async (onText) => {
      setMode('listening', 'Starting the microphone…');
      const { signal } = controller;
      const session = await listenLive({ onLevel: (level) => { micLevel = level; }, onText });
      if (signal.aborted) session.stop();
      current = { stop: session.stop, cancel: () => { controller.abort(); session.stop(); } };
      setMode('listening', 'Listening. Tap when you’re done');
      const text = await session.text;
      current = { stop: () => controller.abort(), cancel: () => controller.abort() };
      setMode('thinking', 'Marking…');
      return text;
    },
    // The app reads the line to itself. Words it can't hear in its own clear voice don't count against the student.
    check: async (point) => {
      const clip = await synthesize(point.text);
      const said = wordsSaid(await transcribe(clip.samples, clip.sampleRate), point.words);
      return point.words.filter((word) => said.has(word));
    },
    onPoint: () => string.pluck(0.5, 1.2),
  });
});

// ---------- What the SDK is doing ----------

const calls = [];
onCall((call) => {
  if (!ready) return;
  calls.unshift(call);
  calls.length = Math.min(calls.length, 12);
  $('sdk').hidden = false;
  $('sdk').textContent = `${call.name} · ${Math.round(call.ms)} ms · on this device`;
  if ($('calls').open) listCalls();
});

function listCalls() {
  $('calls-list').replaceChildren(...calls.map(({ name, ms, detail }) => {
    const row = document.createElement('tr');
    const what = document.createElement('th');
    const time = document.createElement('td');
    const note = document.createElement('small');
    what.scope = 'row';
    note.textContent = detail;
    what.append(name, note);
    time.textContent = `${Math.round(ms)} ms`;
    row.append(what, time);
    return row;
  }));
}
$('sdk').addEventListener('click', () => {
  listCalls();
  $('calls').showModal();
});

$('points').addEventListener('click', () => {
  const points = keyPoints(allPassages());
  const heading = addTurn($('study-chat'), 'assistant', points.length ? 'Key points, in your notes’ own words:' : 'These notes are too short to pick key points from.');
  for (const point of points) addToThread($('study-chat'), noteQuote(point));
  heading.scrollIntoView({ block: 'start' });
});

// Opening the phone keyboard shrinks the page. Keep the newest words in view.
addEventListener('resize', () => followChat(tab === 'study' ? $('study-chat') : $('chat')));

// ---------- Installing ----------

let installPrompt = null;
const offerInstall = (event) => {
  installPrompt = event;
  for (const button of document.querySelectorAll('.install')) button.hidden = !event;
};
addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  offerInstall(event);
});
addEventListener('appinstalled', () => {
  offerInstall(null);
  count('installs');
});
for (const button of document.querySelectorAll('.install')) {
  button.addEventListener('click', async () => {
    const prompt = installPrompt;
    offerInstall(null); // the browser lets it be used once
    await prompt?.prompt();
  });
}

// ---------- Stats ----------

const REFRESH_MS = 15_000; // as long as api/stats.js lets an answer be reused
let statsTimer;

function fillStats(totals) {
  const all = { ...totals, questions: (totals.voice ?? 0) + (totals.chat ?? 0) + (totals.study ?? 0) };
  for (const cell of document.querySelectorAll('[data-everyone]')) cell.textContent = (all[cell.dataset.everyone] ?? 0).toLocaleString();
}

async function showStats() {
  await send();
  const { totals, savedAt, fresh } = await everyone();
  if (totals) fillStats(totals);
  if (fresh) {
    $('stats-note').textContent = `Updates by itself every ${REFRESH_MS / 1000} seconds.`;
    return;
  }
  const held = waiting();
  const notes = [navigator.onLine ? 'The totals aren’t available right now.' : 'You’re offline.'];
  if (totals) {
    const when = new Date(savedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    notes.push(`These totals are from ${when}${held ? ', plus what you’ve done since' : ''}.`);
  } else if (!navigator.onLine) notes.push('The totals need the internet to load.');
  if (held) notes.push(`${held === 1 ? '1 count is' : `${held} counts are`} waiting to be sent when you’re back online.`);
  $('stats-note').textContent = notes.join(' ');
}

function openStats() {
  $('stats-share').checked = sharing();
  $('stats-note').textContent = 'Getting the latest totals…';
  $('stats').showModal();
  showStats();
  statsTimer = setInterval(() => { if (!document.hidden) showStats(); }, REFRESH_MS);
}
$('stats-open').addEventListener('click', openStats);
$('stats').addEventListener('close', () => clearInterval(statsTimer));
for (const event of ['online', 'offline']) addEventListener(event, () => { if ($('stats').open) showStats(); });
if (options.has('stats')) openStats(); // ?stats opens the totals directly
$('stats-share').addEventListener('change', () => setSharing($('stats-share').checked));
addEventListener('online', send);
send();

// ---------- Speed and battery test ----------

$('bench-start').textContent = `Start ${minutes}-minute test`;
$('bench-open').addEventListener('click', () => {
  $('stats').close();
  $('bench').showModal();
});
for (const dialog of [$('bench'), $('notes'), $('stats'), $('calls')]) {
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close(); // a click outside the panel
  });
}

const runTest = () => turn(async (controller) => {
  setMode('testing', 'Testing. Tap to stop');
  $('bench-copy').hidden = true;
  $('bench-result').hidden = false;
  await runBenchmark({
    minutes,
    signal: controller.signal,
    onUpdate: (report) => { $('bench-result').textContent = report; },
  });
  $('bench-copy').hidden = false;
});
$('bench-start').addEventListener('click', () => {
  if (current) current.stop();
  else runTest();
});
$('bench-copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('bench-result').textContent);
  $('bench-copy').textContent = 'Copied';
  setTimeout(() => { $('bench-copy').textContent = 'Copy results'; }, 1500);
});

// ---------- Start up ----------

/** Without a fraction the time left is unknown, so a pulse runs along the string instead. */
function showProgress(label, fraction = null) {
  show('progress');
  $('percent').textContent = fraction === null ? '' : `${Math.floor(fraction * 100)}%`;
  $('progress-label').textContent = label;
  if (fraction === null) $('progress-bar').removeAttribute('value');
  else $('progress-bar').value = fraction;
  string.setMode(fraction === null ? 'thinking' : 'rest');
  string.setFill(fraction ?? 1);
}

async function prepare() {
  showError('');
  try {
    await loadModels((label, fraction) => showProgress(`${label}…`, fraction));
  } catch (error) {
    console.error(error);
    showSetup();
    showError(navigator.onLine ? error : 'You’re offline, and the models aren’t on this device yet. Connect once to download them.');
    return;
  }
  await openLibrary();
  showNotes();
  show('talk');
  string.setFill(1);
  // ?mode=study opens a tab directly. Otherwise it is the one used last.
  const wanted = [options.get('mode'), localStorage.getItem('tab')].find((name) => name in TABS);
  openTab(wanted ?? 'voice');
  string.pluck(0.3, 1.4);
  ready = true;
  countDownload();
  updateBadge();
  if (!navigator.onLine) flyPlane($('plane'), string);
  const info = engineInfo();
  $('calls-engine').textContent = $('engine').textContent = `SDK ${info.sdk}. Language model on ${info.llm === 'webgpu' ? 'GPU' : 'CPU'}, speech on ${info.speech === 'webgpu' ? 'GPU' : 'CPU'}.`;
}

/** The service worker must be in charge before the engines load, so it can save them for offline use. */
async function saveForOffline() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const controlled = new Promise((resolve) => {
    if (navigator.serviceWorker.controller) resolve();
    navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
  });
  await navigator.serviceWorker.register('/sw.js');
  await Promise.race([controlled, new Promise((resolve) => { setTimeout(resolve, 10_000); })]);
}

addEventListener('online', updateBadge);
addEventListener('offline', () => {
  updateBadge();
  if (ready) flyPlane($('plane'), string);
});
$('download').addEventListener('click', prepare);
$('size').textContent = Math.round(DOWNLOAD_BYTES / 1e6);
updateBadge();

function showSetup() {
  show('setup');
  string.setMode('rest');
  string.setFill(0);
}

try {
  showProgress('Starting the AI engine. The first time can take a minute…');
  await saveForOffline().catch((error) => console.warn('Offline copy unavailable:', error));
  if (await startEngines(acceleration)) await prepare();
  else showSetup();
} catch (error) {
  console.error(error);
  show('failed');
  string.setMode('rest');
  $('badge').textContent = 'Could not start';
  showError(`This browser could not start the AI engine. Use a recent Chrome. (${error?.message ?? error})`);
}
