// The full loop, over and over, with no person needed: the app speaks a
// question to itself, transcribes it, answers it and says the answer aloud.
import { answer, engineInfo, synthesize, transcribe } from './assistant.js';

const QUESTIONS = [
  'Why is the sky blue?',
  'What is photosynthesis?',
  'How does a battery work?',
  'Why do we have seasons?',
  'What does a vaccine do?',
  'How do airplanes fly?',
];

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export async function runBenchmark({ minutes, signal, onUpdate }) {
  const battery = await navigator.getBattery?.();
  const startLevel = battery?.level;
  let charged = battery?.charging ?? false;
  const noteCharging = () => { charged ||= battery.charging; };
  battery?.addEventListener('chargingchange', noteCharging);
  const wakeLock = await navigator.wakeLock?.request('screen').catch(() => null);

  const firstWords = [];
  const speeds = [];
  let wentOnline = navigator.onLine;
  const clips = new Map();
  const start = performance.now();
  const elapsed = () => (performance.now() - start) / 60_000;

  const report = (finished) => {
    const info = engineInfo();
    const lines = [
      finished ? `Ran for ${elapsed().toFixed(1)} minutes` : `Running: ${elapsed().toFixed(1)} of ${minutes} minutes`,
      `Questions answered: ${firstWords.length}`,
    ];
    if (firstWords.length) {
      lines.push(
        `Time to first word: ${(median(firstWords) / 1000).toFixed(1)} s (median)`,
      );
    }
    if (speeds.length) {
      lines.push(`Speed: ${median(speeds).toFixed(1)} tokens per second (median)`);
    }
    if (!battery) lines.push('Battery: this browser does not report it');
    else if (charged) lines.push('Battery: not measured, the device was charging');
    else {
      const used = Math.round((startLevel - battery.level) * 100);
      lines.push(`Battery: ${Math.round(startLevel * 100)}% to ${Math.round(battery.level * 100)}% (${used} points used)`);
    }
    lines.push(
      `Network: ${wentOnline ? 'was on for some of the test' : 'off the whole time'}`,
      'API cost: ₹0',
      `Language model on ${info.llm === 'webgpu' ? 'GPU' : 'CPU'}, RunAnywhere SDK ${info.sdk}`,
      navigator.userAgent,
    );
    onUpdate(lines.join('\n'));
  };

  try {
    for (let i = 0; elapsed() < minutes && !signal.aborted; i += 1) {
      report(false);
      const question = QUESTIONS[i % QUESTIONS.length];
      if (!clips.has(question)) clips.set(question, await synthesize(question));
      const clip = clips.get(question);
      const startedAt = performance.now(); // the moment the question has been "heard"
      const heard = await transcribe(clip.samples, clip.sampleRate);
      const result = await answer(heard, [], { startedAt, signal, onText() {}, onSpeaking() {} });
      wentOnline ||= navigator.onLine;
      if (!signal.aborted && result.firstWordMs !== null) {
        firstWords.push(result.firstWordMs);
        if (result.tokens >= 5) speeds.push(result.tokensPerSecond);
      }
    }
  } finally {
    battery?.removeEventListener('chargingchange', noteCharging);
    await wakeLock?.release();
    report(true);
  }
}
