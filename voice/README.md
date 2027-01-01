# Offline Voice Buddy

Speak, and an AI on your phone answers out loud. Hearing, thinking and speaking all run inside Chrome through the
[RunAnywhere Web SDK](https://www.npmjs.com/package/@runanywhere/web), so it works in airplane mode.

**Live:** https://offline-voice-buddy.vercel.app

<img src="../docs/voice.jpg" width="300" alt="The voice app answering a spoken question with the network off">

## Try it on a phone

1. On Wi-Fi, open the link in Chrome on Android and tap **Download models** (400 MB, once).
2. Wait for "Running on this device". In Chrome's menu, choose **Add to Home screen**.
3. Turn on airplane mode, open the app again and tap the microphone.

| Model | Job | Size |
|---|---|---|
| Whisper tiny (English) | Speech to text | 104 MB |
| LFM2.5 350M | Writes the answer | 229 MB |
| Piper Lessac | Text to speech | 67 MB |

## Measure it

Unplug the phone, open **Measure speed and battery** and start the 10-minute test. The app asks itself questions
through the same hearing, thinking and speaking steps, then reports time to first word, tokens per second and battery
used. **Copy results** puts them on the clipboard.

Results so far, from Chrome on an Apple M5 Mac. **These are not phone numbers**, and a budget phone will be slower:

| | Time to first word | Tokens per second |
|---|---|---|
| GPU | 1.9 s | 50 |
| CPU only | 2.2 s | 26 |

Medians from 30-second runs. When you speak, the clock starts when your voice stops, so the app's 0.9 s wait for
silence is included. In the test there is no such wait.

Add `?engine=cpu` to the address to turn the GPU off. On some phones that may be faster.

## Run it locally

```bash
cd voice
npm install
npm run build && npm run preview
```

Open http://localhost:5180. `npm run dev` also works, but without the offline copy.

## How it works

- [`src/assistant.js`](src/assistant.js) has all the SDK code: load the models, listen, transcribe, answer, speak.
- [`src/benchmark.js`](src/benchmark.js) is the speed and battery test.
- [`public/sw.js`](public/sw.js) keeps the page and engines on the phone so it opens with no network.

With a GPU, each sentence is spoken while the next is still being written. The SDK can't stream on CPU yet, so there
the answer is kept to one sentence.

## Limits

- It is a very small model. It gets facts wrong, so treat it as a demo.
- It can't know live facts and tends to invent them. Common questions about today's weather, scores, prices or the time
  get a fixed "I can't check that" reply from a simple rule, not from the model.
- English only.
- The LFM2.5 model has its own [licence](https://huggingface.co/LiquidAI/LFM2.5-350M-GGUF/blob/main/LICENSE). Read it before
  commercial use.
