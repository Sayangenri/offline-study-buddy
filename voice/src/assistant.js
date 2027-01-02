// Everything that touches the RunAnywhere SDK: load three models, then
// speech -> text -> answer -> speech, all inside the browser.
import { InferenceFramework, ModelCategory, ModelFormat, RunAnywhere } from '@runanywhere/web';
import { AudioCapture, AudioPlayback, requestPersistentStorage } from '@runanywhere/web/browser';
import { LlamaCPP } from '@runanywhere/web-llamacpp';
import { ONNX } from '@runanywhere/web-onnx';
import { serveJoined } from './joined-download.js';

const HF = 'https://huggingface.co';
// Made by the scripts in scripts/, and served by this site.
const HEARING = 'nemo-ctc-en-conformer-small-packed'; // the SDK looks for "ctc" in the id
const VOICE = 'vits-piper-en_US-ljspeech-medium-packed';
const packed = (file) => `${location.origin}/models/${file}`;

// The answering model keeps only English vocabulary. That changes the front of the file, so the front
// comes from this site and the other 92 MB straight from the official one.
const ANSWERS_URL = packed('lfm2.5-230m-english.gguf');
const ANSWERS_HEAD = { url: packed('lfm2.5-230m-english.head'), size: 29_310_144 };
const ANSWERS_TAIL = {
  url: `${HF}/LiquidAI/LFM2.5-230M-GGUF/resolve/03502067c64ce32ac4fe87b0cec0310a1a13d3e9/LFM2.5-230M-QAD-Q4_0.gguf`,
  from: 57_438_176,
  size: 91_642_880,
};
serveJoined(ANSWERS_URL, ANSWERS_HEAD, ANSWERS_TAIL);

const MODELS = [
  {
    id: HEARING,
    name: 'the hearing model',
    category: ModelCategory.MODEL_CATEGORY_SPEECH_RECOGNITION,
    framework: InferenceFramework.INFERENCE_FRAMEWORK_SHERPA,
    format: ModelFormat.MODEL_FORMAT_ONNX,
    url: packed(`${HEARING}.tar.gz`),
    archive: 'tarGz',
    sizeBytes: 13_625_575,
    memoryRequiredBytes: 90_000_000,
  },
  {
    id: 'lfm2.5-230m-english-q4_0',
    name: 'the thinking model',
    category: ModelCategory.MODEL_CATEGORY_LANGUAGE,
    framework: InferenceFramework.INFERENCE_FRAMEWORK_LLAMA_CPP,
    format: ModelFormat.MODEL_FORMAT_GGUF,
    url: ANSWERS_URL,
    sizeBytes: ANSWERS_HEAD.size + ANSWERS_TAIL.size,
    memoryRequiredBytes: 190_000_000,
    contextLength: 2048,
  },
  {
    id: VOICE,
    name: 'the voice',
    category: ModelCategory.MODEL_CATEGORY_SPEECH_SYNTHESIS,
    framework: InferenceFramework.INFERENCE_FRAMEWORK_SHERPA,
    format: ModelFormat.MODEL_FORMAT_ONNX,
    url: packed(`${VOICE}.tar.gz`),
    archive: 'tarGz',
    sizeBytes: 14_709_838,
    memoryRequiredBytes: 90_000_000,
  },
];
const LLM_ID = MODELS[1].id;
export const DOWNLOAD_BYTES = MODELS.reduce((sum, model) => sum + model.sizeBytes, 0);

// Workaround for SDK 0.20.27: on CPU, hearing and speaking fail to load because nothing has created the
// shared thread pool they expect. Loading any plain ONNX model first creates it, so this is a
// 250-byte one shipped with the page. Details are in NOTES.md.
const WARMUP = {
  id: 'cpu-speech-warmup',
  name: 'CPU speech warm-up',
  category: ModelCategory.MODEL_CATEGORY_EMBEDDING,
  framework: InferenceFramework.INFERENCE_FRAMEWORK_ONNX,
  format: ModelFormat.MODEL_FORMAT_ONNX,
  files: [
    { url: `${location.origin}/warmup/model.onnx`, filename: 'model.onnx', role: 'primary', sizeBytes: 250 },
    { url: `${location.origin}/warmup/vocab.txt`, filename: 'vocab.txt', role: 'vocabulary', sizeBytes: 31 },
  ],
  sizeBytes: 281,
};

// With a GPU the SDK streams words as they are written. On CPU it hands over the whole answer
// at the end, so there the answer is kept to one sentence to keep the wait short.
const STYLE = {
  webgpu: { prompt: 'You are a voice assistant. Answer in one to three short, plain sentences.', maxTokens: 120 },
  cpu: { prompt: 'You are a voice assistant. Answer in one short, plain sentence.', maxTokens: 48 },
};
// Typed conversations can run longer. In study mode the model is handed the notes to answer from.
const WRITTEN = {
  chat: { prompt: 'You are a helpful assistant. Answer clearly in one short paragraph of plain text.', webgpu: 220, cpu: 90 },
  study: { prompt: 'You help a student revise. Use only the text you are given. Answer in one to three short, plain sentences.', webgpu: 120, cpu: 60 },
};
// A model this small makes up an answer when asked for live facts, whatever the prompt says.
// So the obvious cases never reach it.
const LIVE_FACTS = new RegExp([
  /\b(weather|temperature)\b.*\b(today|tonight|tomorrow|now|outside|like)\b/,
  /\b(today|tonight|tomorrow|yesterday|latest|last night)\b.*\b(weather|news|score|match|game|price|date)\b/,
  /\b(news|score|match|game|prices?|headlines)\b.*\b(today|tonight|yesterday|now|latest|last night)\b/,
  /\bwhat time is it\b|\bwhat('s| is) the (time|date)\b|\bwhat (day|date) is (it|today)\b/,
].map((rule) => rule.source).join('|'), 'i');
const LIVE_REPLY = 'I work offline, so I can’t check that.';
export const needsInternet = (question) => LIVE_FACTS.test(question);

function style(kind) {
  const engine = RunAnywhere.runtime.active === 'webgpu' ? 'webgpu' : 'cpu';
  return WRITTEN[kind] ? { prompt: WRITTEN[kind].prompt, maxTokens: WRITTEN[kind][engine] } : STYLE[engine];
}
const MAX_HISTORY = 4; // messages: keeps prompts short, which keeps slow phones quick

/** Called after each SDK call with { name, ms, detail }, so the screen can show what is running. */
let report = () => {};
export function onCall(listener) {
  report = listener;
}
const seconds = (samples, sampleRate) => `${(samples.length / sampleRate).toFixed(1)} s`;

const playback = new AudioPlayback();
const NEEDED = [WARMUP, ...MODELS];

/** Start the SDK and its two engines. Returns true if the models are already on this device. */
export async function startEngines(acceleration) {
  if (!crossOriginIsolated) {
    throw new Error('This page needs the COOP and COEP headers. Open it in Chrome from the original link.');
  }
  await RunAnywhere.initialize({ environment: 'development' });
  await LlamaCPP.register({ acceleration, requireBackendWorker: true });
  // These small speech models run faster on CPU, which also leaves the GPU to the language model.
  await ONNX.register({ acceleration: 'cpu', threads: 2, requireBackendWorker: true });
  for (const model of NEEDED) RunAnywhere.models.register(model);
  await RunAnywhere.storage.refresh();
  return missingModels().length === 0;
}

function missingModels() {
  const saved = new Set(RunAnywhere.models.list({ downloadedOnly: true }).map((model) => model.id));
  return NEEDED.filter((model) => !saved.has(model.id));
}

async function download(model, onFraction) {
  for await (const event of RunAnywhere.models.download(model.id)) {
    if (event.type === 'progress') {
      onFraction(Math.min(1, event.overallProgress ?? event.bytesDone / event.bytesTotal ?? 0));
    } else if (event.type === 'failed') {
      throw new Error(event.error?.message ?? `Could not download ${model.name}.`);
    }
  }
}

/** Download whatever is missing, then load all three models. */
export async function loadModels(onStatus) {
  const missing = missingModels();
  if (missing.length) await requestPersistentStorage();
  let done = DOWNLOAD_BYTES - missing.reduce((sum, model) => sum + model.sizeBytes, 0);
  const report = (model) => (fraction) => onStatus(
    `Downloading ${model.name}`, Math.min(1, (done + model.sizeBytes * fraction) / DOWNLOAD_BYTES),
  );
  for (const model of missing) {
    await download(model, report(model));
    done += model.sizeBytes;
  }
  for (const model of NEEDED) {
    onStatus(`Loading ${model.name}`, null);
    try {
      await RunAnywhere.models.load(model.id);
    } catch (error) {
      // Closing the page mid-download can leave a broken copy that the SDK lists as complete.
      if (!navigator.onLine) throw error;
      console.warn(`${model.id} did not load, downloading it again:`, error);
      await RunAnywhere.models.delete(model.id);
      RunAnywhere.models.register(model);
      await download(model, (fraction) => onStatus(`Repairing ${model.name}`, fraction));
      onStatus(`Loading ${model.name}`, null);
      await RunAnywhere.models.load(model.id);
    }
  }
  await removeOldModels().catch((error) => console.warn('Could not clear old models:', error));
  // The first use of each model is slow, so get it over with before the first real question.
  onStatus('Warming up', null);
  const clip = await synthesize('Hello there.');
  await transcribe(clip.samples, clip.sampleRate);
  await RunAnywhere.llm.generate('Say hi.', { model: LLM_ID, maxOutputTokens: 4 });
}

/** Free the space taken by models that earlier versions of this app used. */
async function removeOldModels() {
  const current = new Set(NEEDED.map((model) => model.id));
  let folder = await navigator.storage.getDirectory();
  for (const name of ['RunAnywhere', 'Models']) folder = await folder.getDirectoryHandle(name);
  for await (const engine of folder.values()) {
    if (engine.kind !== 'directory') continue;
    const old = [];
    for await (const id of engine.keys()) if (!current.has(id)) old.push(id);
    for (const id of old) await engine.removeEntry(id, { recursive: true });
  }
}

export function engineInfo() {
  return { sdk: RunAnywhere.version, llm: RunAnywhere.runtime.active, speech: ONNX.accelerationMode };
}

// ---------- Listening ----------

const SILENCE_MS = 900;
const MAX_LISTEN_MS = 20_000;
const NO_SPEECH_MS = 7_000;

/** Record until the person stops talking, or until stop() is called. */
export async function listen(onLevel) {
  const capture = new AudioCapture({ sampleRate: 16_000 });
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });
  const started = performance.now();
  let quietest = Infinity;
  let spoke = false;
  let lastVoice = 0;

  await capture.start((chunk) => {
    const rms = Math.sqrt(chunk.reduce((sum, x) => sum + x * x, 0) / chunk.length);
    const now = performance.now();
    if (rms > 0) quietest = Math.min(quietest, rms);
    onLevel(Math.min(1, rms * 8));
    if (rms > Math.max(0.01, Math.min(quietest * 3, 0.05))) {
      spoke = true;
      lastVoice = now;
    }
    if (spoke ? now - lastVoice > SILENCE_MS : now - started > NO_SPEECH_MS) finish();
    if (now - started > MAX_LISTEN_MS) finish();
  });

  return {
    stop: () => finish(),
    recording: finished.then(() => {
      const sampleRate = capture.actualSampleRate;
      const samples = capture.getAudioBuffer();
      capture.stop();
      // Silence detection waits on purpose, so the clock starts when the voice stopped.
      return { samples, sampleRate, spoke, endedAt: spoke ? lastVoice : performance.now() };
    }),
  };
}

const PAUSE_MS = 600;
const LIVE_EVERY_MS = 500;
const THINKING_MS = 4_500; // people stop to think when they explain something
const MAX_EXPLAIN_MS = 90_000;
const MAX_PIECE_S = 12;

/**
 * Listen to a longer explanation and write it down while the person is still talking.
 * `onText` gets everything heard so far. Resolves with the whole text.
 */
export async function listenLive({ onLevel, onText }) {
  const capture = new AudioCapture({ sampleRate: 16_000 });
  const started = performance.now();
  let chunks = []; // the sentence being said now
  let size = 0;
  let done = '';
  let quietest = Infinity;
  let lastVoice = 0;
  let inPiece = false;
  let stopped = false;

  await capture.start((chunk) => {
    const rms = Math.sqrt(chunk.reduce((sum, x) => sum + x * x, 0) / chunk.length);
    if (rms > 0) quietest = Math.min(quietest, rms);
    onLevel(Math.min(1, rms * 8));
    chunks.push(chunk.slice());
    size += chunk.length;
    if (rms > Math.max(0.01, Math.min(quietest * 3, 0.05))) {
      lastVoice = performance.now();
      inPiece = true;
    } else if (!inPiece) {
      // Keep only a moment of the silence before a sentence.
      while (size - chunks[0].length > capture.actualSampleRate * 0.3) size -= chunks.shift().length;
    }
  });

  const write = async () => {
    const samples = new Float32Array(size);
    let at = 0;
    for (const chunk of chunks) {
      samples.set(chunk, at);
      at += chunk.length;
    }
    return transcribe(samples, capture.actualSampleRate);
  };

  const text = (async () => {
    try {
      for (;;) {
        await new Promise((resolve) => { setTimeout(resolve, LIVE_EVERY_MS); });
        const now = performance.now();
        const over = stopped || now - started > MAX_EXPLAIN_MS
          || (lastVoice ? now - lastVoice > THINKING_MS : now - started > NO_SPEECH_MS * 2);
        if (inPiece) {
          const ended = over || now - lastVoice > PAUSE_MS || size > MAX_PIECE_S * capture.actualSampleRate;
          const count = chunks.length;
          const words = await write();
          const sofar = `${done} ${words}`.trim();
          onText(sofar);
          if (ended) {
            done = sofar;
            // What was said while this piece was being written belongs to the next one.
            size -= chunks.splice(0, count).reduce((sum, chunk) => sum + chunk.length, 0);
            inPiece = lastVoice > now;
          }
        }
        if (over) return done;
      }
    } finally {
      capture.stop();
    }
  })();
  return { stop: () => { stopped = true; }, text };
}

export async function transcribe(samples, sampleRate) {
  const from = performance.now();
  const result = await RunAnywhere.stt.transcribe(RunAnywhere.AudioInput.float32(samples, sampleRate));
  report({ name: 'stt.transcribe', ms: performance.now() - from, detail: `${seconds(samples, sampleRate)} of your voice` });
  const text = result.text.trim(); // this model writes in lower case
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ---------- Answering ----------

/** Cut finished sentences off the front of `text`. The very first piece may end at a comma, to start talking sooner. */
export function takeSentences(text, isFirst) {
  const pieces = [];
  let rest = text;
  for (;;) {
    const sentence = rest.match(/^[\s\S]*?[.!?]["')]?\s+/)?.[0];
    const clause = isFirst && !pieces.length ? rest.match(/^[\s\S]{24,}?[,;:]\s+/)?.[0] : undefined;
    const piece = clause && (!sentence || clause.length < sentence.length) ? clause : sentence;
    if (!piece) return { pieces, rest };
    pieces.push(piece.trim());
    rest = rest.slice(piece.length);
  }
}

// The clip being played, so the screen can move with the voice.
let nowPlaying = null;

/** How loud the app's own voice is at this moment, 0 to 1. */
export function voiceLevel() {
  if (!nowPlaying) return 0;
  const { samples, sampleRate, startedAt } = nowPlaying;
  const from = Math.floor((performance.now() - startedAt) / 1000 * sampleRate);
  const window = samples.subarray(from, from + Math.floor(sampleRate * 0.03));
  if (!window.length) return 0;
  return Math.min(1, Math.sqrt(window.reduce((sum, x) => sum + x * x, 0) / window.length) * 8);
}

const readable = (text) => text.replace(/[*_#`]/g, '').replace(/[^\S\n]+/g, ' ').trim();
const speakable = (text) => readable(text).replace(/\s+/g, ' ');

export async function synthesize(text) {
  const from = performance.now();
  const audio = await RunAnywhere.tts.synthesize(text, { format: 'pcm' });
  const bytes = audio.data.slice(); // copy: the samples must start on a 4-byte boundary
  const clip = { samples: new Float32Array(bytes.buffer, 0, bytes.byteLength >> 2), sampleRate: audio.sampleRate };
  report({ name: 'tts.synthesize', ms: performance.now() - from, detail: `${seconds(clip.samples, clip.sampleRate)} of speech` });
  return clip;
}

/**
 * Answer a question. With `aloud`, sentences are spoken while the rest is still being written.
 * `kind` is voice, chat or study. `notes` is text to answer from, and `fixed` a ready-made answer.
 * Returns the answer and its timings; `startedAt` is when the person stopped talking.
 */
export async function answer(question, history, {
  startedAt, signal, onText, onSpeaking, kind = 'voice', aloud = true, notes = '', fixed = '',
}) {
  const { prompt, maxTokens } = style(kind);
  const messages = [
    { role: 'system', content: prompt },
    ...history.slice(-MAX_HISTORY),
    { role: 'user', content: notes ? `${notes}\n\nUsing only the text above, answer this: ${question}` : question },
  ];
  let text = '';
  let pending = '';
  let spoken = 0;
  let firstWordMs = null;
  let result = null;
  let failure = null;

  // Two lanes: synthesis feeds playback, so the next sentence is ready when one ends.
  let synthesis = Promise.resolve();
  let playing = Promise.resolve();
  const say = (piece) => {
    const clean = speakable(piece);
    if (!clean || !aloud) return;
    spoken += 1;
    const audio = synthesis.then(() => (signal.aborted || failure ? null : synthesize(clean)));
    synthesis = audio.catch((error) => { failure ??= error; });
    playing = playing.then(async () => {
      const clip = await audio.catch(() => null);
      if (!clip?.samples.length || signal.aborted) return;
      if (firstWordMs === null) {
        firstWordMs = performance.now() - startedAt;
        onSpeaking();
      }
      nowPlaying = { ...clip, startedAt: performance.now() };
      await playback.play(clip.samples, clip.sampleRate);
      nowPlaying = null;
    });
  };
  const silence = () => {
    nowPlaying = null;
    playback.stop();
  };
  signal.addEventListener('abort', silence, { once: true });

  try {
    const ready = fixed || (!notes && needsInternet(question) ? LIVE_REPLY : '');
    if (ready) {
      text = ready;
      pending = text;
      onText(text);
    }
    const from = performance.now();
    const stream = ready ? [] : RunAnywhere.llm.generateStream(messages, {
      model: LLM_ID, maxOutputTokens: maxTokens, temperature: 0.2, repetitionPenalty: 1.05,
    });
    for await (const event of stream) {
      if (signal.aborted) break; // leaving the loop cancels the generation
      if (event.type === 'textDelta') {
        text += event.text;
        if (!aloud && text.trim()) firstWordMs ??= performance.now() - startedAt;
        const { pieces, rest } = takeSentences(pending + event.text, spoken === 0);
        pending = rest;
        pieces.forEach(say);
        onText(readable(text));
      } else if (event.type === 'completed') {
        result = event.result;
        report({ name: 'llm.generateStream', ms: performance.now() - from, detail: `${result.outputTokens} tokens` });
      } else if (event.type === 'failed') {
        throw new Error(event.error?.message ?? 'The model stopped early.');
      }
    }
    if (!signal.aborted) say(pending);
    await playing;
    if (failure) throw failure;
  } finally {
    signal.removeEventListener('abort', silence);
  }
  return {
    text: readable(text),
    firstWordMs,
    tokens: result?.outputTokens ?? 0,
    tokensPerSecond: result?.tokensPerSecond ?? 0,
  };
}
