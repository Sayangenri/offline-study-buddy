# Build an offline study buddy in 30 minutes with RunAnywhere

Load a PDF of lecture notes, ask questions, and get answers that name the page they came from. The
language model, the embeddings and the search all run on your laptop through the
[RunAnywhere SDK](https://github.com/RunanywhereAI/runanywhere-sdks). After the first model download,
it works with Wi-Fi off.

![The study buddy answering a question about the sample notes](docs/screenshot.jpg)

There is also a **voice version that runs on an Android phone**, in the browser:
[try it live](https://offline-voice-buddy.vercel.app) or read [`voice/`](voice/).

**You need:** an Apple Silicon Mac, Xcode Command Line Tools (`xcode-select --install`), Python 3.12
and about 6 GB of free disk space. Most of the 30 minutes is the computer compiling, not you typing.

## 1. Set up

```bash
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
./scripts/install_sdk.sh
```

RunAnywhere's Python SDK is not on PyPI yet, so the script builds it from a pinned commit, following the
steps in the SDK's own README. You only do this once.

## 2. Run it

```bash
streamlit run app.py
```

The first start downloads two models, about 1.3 GB in total, to `~/.runanywhere`:

| Model | Job | Size |
|---|---|---|
| `qwen3.5-2b` | Writes the answers | 1.2 GB |
| `minilm` | Turns text into vectors for search | 90 MB |

Then turn Wi-Fi off, click **Use the sample notes** and try:

- How much ATP and NADPH does it take to make one glucose?
- Which photosystem acts first, and why are they numbered that way?
- Who won the 2018 World Cup? (It should say this isn't in your notes.)

## 3. How it works

All the SDK code is in [`study_buddy.py`](study_buddy.py). The page itself is in [`app.py`](app.py).

### Stream a chat reply

One call starts the SDK, and one call streams a reply:

```python
import runanywhere as ra
from runanywhere import LlmOptions

ra.initialize()
for event in ra.llm.generate_stream("What is a chloroplast?", LlmOptions(model="qwen3.5-2b")):
    if event.is_token:
        print(event.text, end="", flush=True)
ra.reset()
```

`python stage1_chat.py` is this idea as a small terminal chat. Get it working before you add the PDF.

### Index the PDF, one document per page

The SDK has retrieval built in. Each page goes in as its own document with its number attached, so every
search result knows its page:

```python
session = ra.rag.open(
    ModelRef("minilm"), config=RagConfig(top_k=4, chunk_size=160, chunk_overlap=32)
)
session.ingest([RagDocument(text, {"page": str(n)}, id=f"page-{n}") for n, text in pages])

for match in session.search("Where does the Calvin cycle happen?"):
    print(match.metadata["page"], match.text)
```

### Answer from the notes

The matching passages go into the prompt, with an instruction to use nothing else and to say so when the
answer isn't there. The reply comes from the same `ra.llm.generate_stream` call as the chat.

### Cite the right page

Search always returns four passages, even when only one is relevant. Once the answer is finished,
`supporting()` compares it with each passage using `ra.embeddings.embed` and shared words, and cites only
the close matches.

## 4. Check that it is really offline

The badge under the title changes to "network is off" a couple of seconds after you turn Wi-Fi off. For a
stricter test, macOS can block the app from reaching anything except your own machine:

```bash
sandbox-exec -f scripts/offline.sb streamlit run app.py
```

## Limits

- Scanned PDFs have no selectable text, so they need OCR first.
- With a PDF loaded, each question stands alone. "Why is that?" won't know what "that" was.
- Citations were tuned on the sample notes. A small model can still get things wrong, so "Show the passages" lets
  you check.
- The install script covers Apple Silicon Macs. The SDK also supports Linux and Windows with extra steps.

## What I'd add next

- **Voice questions about your notes.** The voice app answers general questions. Joining the two would let a
  student ask about the PDF out loud.
- **A Flutter mobile version.** RunAnywhere's Flutter SDK covers chat, embeddings and RAG too, so the
  same design could run on a phone.
- **Follow-up questions about the PDF,** by rewriting each question using the chat so far before searching.

I kept a list of what was unclear in the SDK and docs, with suggested fixes, in [NOTES.md](NOTES.md).
