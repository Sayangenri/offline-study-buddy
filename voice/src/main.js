import { DOWNLOAD_BYTES, answer, engineInfo, listen, loadModels, startEngines, transcribe, voiceLevel } from './assistant.js';
import { runBenchmark } from './benchmark.js';
import { flyPlane, revealWords } from './motion.js';
import { createString } from './string.js';

const $ = (id) => document.getElementById(id);
const SAMPLES = ['Why is the sky blue?', 'What is the capital of Japan?', 'Give me one tip to sleep better.'];

// ?engine=cpu turns the GPU off, and ?minutes=1 shortens the battery test.
const options = new URLSearchParams(location.search);
const acceleration = options.get('engine') === 'cpu' ? 'cpu' : 'auto';

const string = createString($('string'));
const minutes = Number(options.get('minutes')) || 10;

let history = [];
let ready = false;
let micLevel = 0;
let current = null; // { stop } while listening, thinking or speaking

// ---------- Small screen helpers ----------

/** One of: setup, progress, talk, failed. */
function show(screen) {
  document.body.dataset.screen = screen;
  $('setup').hidden = screen !== 'setup';
  $('progress').hidden = screen !== 'progress';
  $('talk').hidden = screen !== 'talk';
}

function updateBadge() {
  const offline = !navigator.onLine;
  $('badge').dataset.state = ready ? 'ready' : 'wait';
  if (ready) $('badge').textContent = offline ? 'Running offline: network is off' : 'Running on this device';
  else $('badge').textContent = offline ? 'No internet' : 'Setting up';
}

function showError(error) {
  const text = typeof error === 'string' ? error : error?.message ?? String(error);
  $('error').textContent = text;
  $('error').hidden = !text;
}

function setMode(mode, status) {
  if (mode) $('mic').dataset.busy = mode;
  else delete $('mic').dataset.busy;
  $('mic').setAttribute('aria-label', mode ? 'Stop' : 'Talk');
  $('status').textContent = status;
  // The string stays still during the speed test, so drawing it doesn't use up battery.
  if (mode === 'listening') string.setMode(mode, () => micLevel);
  else if (mode === 'speaking') string.setMode(mode, voiceLevel);
  else string.setMode(mode === 'thinking' ? mode : 'rest');
  $('bench-start').textContent = mode === 'testing' ? 'Stop test' : `Start ${minutes}-minute test`;
  $('bench-start').disabled = Boolean(mode) && mode !== 'testing';
  for (const button of $('samples').children) button.disabled = Boolean(mode);
}

/** Keep the newest words in view. */
function followChat() {
  $('chat').scrollTop = $('chat').scrollHeight;
}

function addTurn(who, text = '') {
  $('empty').hidden = true;
  const turn = document.createElement('p');
  turn.className = `turn ${who}`;
  turn.textContent = text;
  $('chat').append(turn);
  followChat();
  return turn;
}

function showNumbers({ firstWordMs, tokens, tokensPerSecond }) {
  if (firstWordMs !== null) $('first-word').textContent = `${(firstWordMs / 1000).toFixed(1)} s`;
  if (tokens >= 5) $('speed').textContent = tokensPerSecond.toFixed(0); // too few tokens to time otherwise
}

// ---------- One conversation turn ----------

async function reply(question, startedAt, controller) {
  addTurn('user', question);
  const reveal = revealWords(addTurn('assistant'));
  setMode('thinking', 'Thinking…');
  const result = await answer(question, history, {
    startedAt,
    signal: controller.signal,
    onText: (text) => {
      reveal(text);
      followChat();
    },
    onSpeaking: () => setMode('speaking', 'Speaking. Tap to stop'),
  });
  if (result.text) history.push({ role: 'user', content: question }, { role: 'assistant', content: result.text });
  showNumbers(result);
}

/** Run one turn and always hand the microphone button back. */
async function turn(work) {
  const controller = new AbortController();
  current = { stop: () => controller.abort() };
  showError('');
  let status = 'Tap to talk';
  try {
    status = (await work(controller)) ?? status;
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
  current = { stop: session.stop };
  setMode('listening', 'Listening…');
  const { samples, sampleRate, spoke, endedAt } = await session.recording;
  if (controller.signal.aborted) return undefined;
  if (!spoke) return 'I didn’t hear anything. Tap to try again';
  current = { stop: () => controller.abort() };
  setMode('thinking', 'Understanding…');
  const question = await transcribe(samples, sampleRate);
  if (controller.signal.aborted) return undefined;
  if (!question) return 'I couldn’t make that out. Tap to try again';
  await reply(question, endedAt, controller);
  return undefined;
});

$('mic').addEventListener('click', () => {
  string.pluck(0.5, 0.6);
  if (current) current.stop();
  else talk();
});

for (const question of SAMPLES) {
  const button = document.createElement('button');
  button.textContent = question;
  button.addEventListener('click', () => turn((controller) => reply(question, performance.now(), controller)));
  $('samples').append(button);
}

// ---------- Speed and battery test ----------

$('bench-start').textContent = `Start ${minutes}-minute test`;
$('bench-open').addEventListener('click', () => $('bench').showModal());
$('bench').addEventListener('click', (event) => {
  if (event.target === $('bench')) $('bench').close(); // a click outside the panel
});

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
  show('talk');
  string.setFill(1);
  string.setMode('rest');
  string.pluck(0.3, 1.4);
  ready = true;
  updateBadge();
  if (!navigator.onLine) flyPlane($('plane'), string);
  const info = engineInfo();
  $('engine').textContent = `SDK ${info.sdk}. Language model on ${info.llm === 'webgpu' ? 'GPU' : 'CPU'}, speech on ${info.speech === 'webgpu' ? 'GPU' : 'CPU'}.`;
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
