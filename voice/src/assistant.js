// Everything that touches the RunAnywhere SDK: load three models, then
// speech -> text -> answer -> speech, all inside the browser.
import { InferenceFramework, ModelCategory, ModelFormat, RunAnywhere } from '@runanywhere/web';
import { AudioCapture, AudioPlayback, requestPersistentStorage } from '@runanywhere/web/browser';
import { LlamaCPP } from '@runanywhere/web-llamacpp';
import { ONNX } from '@runanywhere/web-onnx';

const HF = 'https://huggingface.co';
const WHISPER = `${HF}/csukuangfj/sherpa-onnx-whisper-tiny.en/resolve/d026532c022fa99fd789d6b32446a1df7b6bfc43`;

const MODELS = [
  {
    id: 'whisper-tiny-en-int8',
    name: 'Whisper tiny (hearing)',
    category: ModelCategory.MODEL_CATEGORY_SPEECH_RECOGNITION,
    framework: InferenceFramework.INFERENCE_FRAMEWORK_SHERPA,
    format: ModelFormat.MODEL_FORMAT_ONNX,
    files: [
      { url: `${WHISPER}/tiny.en-encoder.int8.onnx`, filename: 'tiny.en-encoder.int8.onnx', role: 'primary', sizeBytes: 12_937_772 },
      { url: `${WHISPER}/tiny.en-decoder.int8.onnx`, filename: 'tiny.en-decoder.int8.onnx', role: 'companion', sizeBytes: 89_853_865 },
      { url: `${WHISPER}/tiny.en-tokens.txt`, filename: 'tiny.en-tokens.txt', role: 'tokenizer', sizeBytes: 835_554 },
    ],
    sizeBytes: 103_627_191,
    memoryRequiredBytes: 180_000_000,
  },
  {
    id: 'lfm2.5-350m-q4_k_m',
    name: 'LFM2.5 350M (thinking)',
    category: ModelCategory.MODEL_CATEGORY_LANGUAGE,
    framework: InferenceFramework.INFERENCE_FRAMEWORK_LLAMA_CPP,
    format: ModelFormat.MODEL_FORMAT_GGUF,
    url: `${HF}/LiquidAI/LFM2.5-350M-GGUF/resolve/657e078c94084481950a2d555a941481f715536b/LFM2.5-350M-Q4_K_M.gguf`,
    sizeBytes: 229_312_224,
    memoryRequiredBytes: 300_000_000,
    contextLength: 2048,
  },
  {
    id: 'vits-piper-en_US-lessac-medium',
    name: 'Piper Lessac (speaking)',
    category: ModelCategory.MODEL_CATEGORY_SPEECH_SYNTHESIS,
    framework: InferenceFramework.INFERENCE_FRAMEWORK_SHERPA,
    format: ModelFormat.MODEL_FORMAT_ONNX,
    url: `${HF}/runanywhere/vits-piper-en_US-lessac-medium/resolve/284ea661463e00d28bb408752c69f433f72bb683/vits-piper-en_US-lessac-medium.tar.gz`,
    archive: 'tarGz',
    sizeBytes: 67_389_394,
    memoryRequiredBytes: 90_000_000,
  },
];
const LLM_ID = MODELS[1].id;
export const DOWNLOAD_BYTES = MODELS.reduce((sum, model) => sum + model.sizeBytes, 0);

// Workaround for SDK 0.20.27: without a usable GPU, hearing and speaking fail to load because
// nothing has created the shared thread pool they expect. Loading any plain ONNX model first
// creates it, so this is a 250-byte one shipped with the page. Details are in NOTES.md.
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

const style = () => STYLE[RunAnywhere.runtime.active] ?? STYLE.cpu;
const MAX_HISTORY = 4; // messages: keeps prompts short, which keeps slow phones quick

const playback = new AudioPlayback();
let needed = MODELS;

/** Start the SDK and its two engines. Returns true if the models are already on this device. */
export async function startEngines(acceleration) {
  if (!crossOriginIsolated) {
    throw new Error('This page needs the COOP and COEP headers. Open it in Chrome from the original link.');
  }
  await RunAnywhere.initialize({ environment: 'development' });
  await LlamaCPP.register({ acceleration, requireBackendWorker: true });
  await ONNX.register({ acceleration, threads: 2, requireBackendWorker: true });
  if (ONNX.accelerationMode === 'cpu') needed = [WARMUP, ...MODELS];
  for (const model of needed) RunAnywhere.models.register(model);
  await RunAnywhere.storage.refresh();
  return missingModels().length === 0;
}

function missingModels() {
  const saved = new Set(RunAnywhere.models.list({ downloadedOnly: true }).map((model) => model.id));
  return needed.filter((model) => !saved.has(model.id));
}

/** Download whatever is missing, then load all three models. */
export async function loadModels(onStatus) {
  const missing = missingModels();
  if (missing.length) await requestPersistentStorage();
  let done = DOWNLOAD_BYTES - missing.reduce((sum, model) => sum + model.sizeBytes, 0);
  for (const model of missing) {
    for await (const event of RunAnywhere.models.download(model.id)) {
      if (event.type === 'progress') {
        const fraction = Math.min(1, event.overallProgress ?? event.bytesDone / event.bytesTotal ?? 0);
        onStatus(`Downloading ${model.name}`, (done + model.sizeBytes * fraction) / DOWNLOAD_BYTES);
      } else if (event.type === 'failed') {
        throw new Error(event.error?.message ?? `Could not download ${model.name}.`);
      }
    }
    done += model.sizeBytes;
  }
  for (const model of needed) {
    onStatus(`Loading ${model.name}`, null);
    await RunAnywhere.models.load(model.id);
  }
  // The first use of each model is slow, so get it over with before the first real question.
  onStatus('Warming up', null);
  const clip = await synthesize('Hello there.');
  await transcribe(clip.samples, clip.sampleRate);
  await RunAnywhere.llm.generate('Say hi.', { model: LLM_ID, maxOutputTokens: 4 });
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

export async function transcribe(samples, sampleRate) {
  const result = await RunAnywhere.stt.transcribe(RunAnywhere.AudioInput.float32(samples, sampleRate));
  return result.text.replace(/\[.*?\]|\(.*?\)/g, '').trim(); // drops "[BLANK_AUDIO]" style tags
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

const speakable = (text) => text.replace(/[*_#`]/g, '').replace(/\s+/g, ' ').trim();

export async function synthesize(text) {
  const audio = await RunAnywhere.tts.synthesize(text, { format: 'pcm' });
  const bytes = audio.data.slice(); // copy: the samples must start on a 4-byte boundary
  return { samples: new Float32Array(bytes.buffer, 0, bytes.byteLength >> 2), sampleRate: audio.sampleRate };
}

/**
 * Answer out loud. Sentences are spoken while the rest is still being written.
 * Returns the answer and its timings; `startedAt` is when the person stopped talking.
 */
export async function answer(question, history, { startedAt, signal, onText, onSpeaking }) {
  const messages = [
    { role: 'system', content: style().prompt },
    ...history.slice(-MAX_HISTORY),
    { role: 'user', content: question },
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
    if (!clean) return;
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
      await playback.play(clip.samples, clip.sampleRate);
    });
  };
  const silence = () => playback.stop();
  signal.addEventListener('abort', silence, { once: true });

  try {
    const live = needsInternet(question);
    if (live) {
      text = LIVE_REPLY;
      pending = text;
      onText(text);
    }
    const stream = live ? [] : RunAnywhere.llm.generateStream(messages, {
      model: LLM_ID, maxOutputTokens: style().maxTokens, temperature: 0.2, repetitionPenalty: 1.05,
    });
    for await (const event of stream) {
      if (signal.aborted) break; // leaving the loop cancels the generation
      if (event.type === 'textDelta') {
        text += event.text;
        const { pieces, rest } = takeSentences(pending + event.text, spoken === 0);
        pending = rest;
        pieces.forEach(say);
        onText(speakable(text));
      } else if (event.type === 'completed') {
        result = event.result;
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
    text: speakable(text),
    firstWordMs,
    tokens: result?.outputTokens ?? 0,
    tokensPerSecond: result?.tokensPerSecond ?? 0,
  };
}
