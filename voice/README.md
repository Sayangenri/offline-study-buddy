# Offline Voice Buddy

Talk, type or study with an AI that lives on your phone. Hearing, thinking and speaking all run inside Chrome through the
[RunAnywhere Web SDK](https://www.npmjs.com/package/@runanywhere/web), so it works in airplane mode.

**Live:** https://offline-voice-buddy.vercel.app

<img src="../docs/voice.jpg" width="300" alt="The voice app answering a spoken question with the network off">

<img src="../docs/teach.jpg" width="300" alt="Teach it back: two points of the notes said, one missed, with the spoken words highlighted">

<img src="../docs/study.jpg" width="300" alt="Study mode showing the line from the notes above the AI's explanation">

- **Voice:** tap, speak, and it answers out loud.
- **Chat:** type a question and read the answer. Tap the microphone there to ask out loud.
- **Teach it back:** in Study, it names a topic from your notes and you explain it out loud. Your hidden notes fill in
  as you speak, and it tells you what you missed.
- **Study:** add a PDF or paste text, then ask about it, take a fill-in-the-blank quiz or list the key points.
  `?mode=study` opens it directly.

## Try it on a phone

1. On Wi-Fi, open the link in Chrome on Android and tap **Download once** (149 MB, once).
2. Wait for "Running on this device". In Chrome's menu, choose **Add to Home screen**.
3. Turn on airplane mode, open the app again and tap the microphone.

| Model | Job | Size |
|---|---|---|
| NeMo Conformer CTC small (English, int8) | Speech to text | 14 MB |
| LFM2.5 230M (Q4_0, English vocabulary only) | Writes the answer | 121 MB |
| Piper LJSpeech (repacked) | Text to speech | 15 MB |

## Measure it

Unplug the phone, tap **Stats**, then **Speed test**, and start the 10-minute test. The app asks itself questions
through the same hearing, thinking and speaking steps, then reports time to first word, tokens per second and battery
used. **Copy results** puts them on the clipboard.

Results so far, from Chrome on an Apple M5 Mac. **These are not phone numbers**, and a budget phone will be slower:

| | Time to first word | Tokens per second |
|---|---|---|
| GPU | 1.3 s | 73 |
| CPU only | 1.5 s | 76 |

Medians from 30-second runs. When you speak, the clock starts when your voice stops, so the app's 0.9 s wait for
silence is included. In the test there is no such wait.

Add `?engine=cpu` to the address to turn the GPU off. Hearing and speaking always run on the CPU. On some phones that may be faster.

## Run it locally

```bash
cd voice
npm install
npm run build && npm run preview
```

Open http://localhost:5180. `npm run dev` also works, but without the offline copy.

## How it works

- [`src/assistant.js`](src/assistant.js) has all the SDK code: load the models, listen, transcribe, answer, speak.
- [`src/teach.js`](src/teach.js) runs Teach it back, and [`src/recall.js`](src/recall.js) picks its topics and marks them.
  `listenLive` transcribes the sentence again every half second while you are still talking.
- [`src/notes.js`](src/notes.js) searches the notes and makes quizzes and key points, without the model.
  [`src/library.js`](src/library.js) reads PDFs and keeps the notes in the browser's private storage.
- [`src/benchmark.js`](src/benchmark.js) is the speed and battery test.
- [`src/string.js`](src/string.js) draws the string across the screen. It fills as the models download and moves with your
  voice and the app's. It stops drawing when still, and during the speed test, so it doesn't add to the battery result.
- [`src/motion.js`](src/motion.js) fades in each word and flies a plane across when the network goes off.
- [`scripts/`](scripts) makes the small model files in `public/models`. See [NOTES.md](../NOTES.md) for what was tried.
- [`src/joined-download.js`](src/joined-download.js) joins our smaller vocabulary to the official model file as it downloads.
- [`src/stats.js`](src/stats.js) counts what the app is used for, and [`api/stats.js`](api/stats.js) keeps everyone's totals.
- [`public/sw.js`](public/sw.js) keeps the page and engines on the phone so it opens with no network.

With a GPU, each sentence is spoken while the next is still being written. The SDK can't stream on CPU yet, so there
the answer is kept to one sentence.

## Stats, and what is sent

**Stats** shows totals from everyone who uses the app: downloads, questions asked in each tab, quizzes finished and installs.
Only those numbers are sent, never a question, an answer or a note. Counts made offline wait on the device and are sent
when it is next online. Until then the panel shows the last totals it loaded, with their date, plus this device's waiting counts. A checkbox in the panel turns this off.
The totals update by themselves while the panel is open, and [`?stats`](https://offline-voice-buddy.vercel.app/?stats) opens it directly.

A download is counted once per browser, when the models are ready. Totals are a guide, not an audit: there are no
accounts, so clearing the browser's storage counts again and a script could add to them.

`api/stats.js` needs a Redis database connected to the Vercel project (`KV_REST_API_URL` and `KV_REST_API_TOKEN`). Without one the app works
as usual and keeps the counts waiting.

## Why the AI doesn't mark you

The obvious design is to let the language model write the questions, mark the answers and explain mistakes. In tests the
230M model wrote wrong questions, and explained that guillotines "were a type of slave". So in Teach it back the notes
decide: a point counts when you say enough of its key words. Before calling a point missed, the app reads that line to
itself and leaves out the words its own hearing model can't recognise. Hearing still makes mistakes, so every missed
point has an **I said this** button.

The line above the text box shows each SDK call and how long it took. Tap it for the list.

See [how it compares with other apps](../launch/COMPARISON.md).

## Why study mode shows your notes first

The model is small and can be wrong even with the right page in front of it: in testing it said a glucose takes three turns
of the Calvin cycle when the notes said six. So the app finds the matching line itself and shows it first, and the AI's
version comes second, marked as possibly wrong. Questions about amounts and dates get the line alone. Quizzes and key
points are cut from the notes' own sentences, so the model can't change them.

## Limits

- Study mode matches words, not meaning, so a question worded very differently from the notes may find nothing, or a less useful line.
- It reads PDFs with real text. Scans, photos and Word files don't work.

- It is a very small model. It gets facts wrong, so treat it as a demo.
- It can't know live facts and tends to invent them. Common questions about today's weather, scores, prices or the time
  get a fixed "I can't check that" reply from a simple rule, not from the model.
- English only: other languages were removed from the model's vocabulary. Names and unusual words are often misheard: in tests it never got "Karnataka" right.
- The LFM2.5 model has its own [licence](https://huggingface.co/LiquidAI/LFM2.5-230M-GGUF/blob/main/LICENSE). Read it before
  commercial use.
