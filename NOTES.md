# Notes on the RunAnywhere docs and SDKs

The Python SDK comes first, then the [Web SDK](#web-sdk).

## Python SDK

Written while building the study buddy against SDK 0.20.37 (commit `2415233`) on an Apple Silicon Mac.
Items are ordered by how much they slowed the build down.

## 1. There is no `pip install runanywhere` yet

The README says so clearly, but it is the biggest hurdle for a new Python user. Installing means
cloning the repo, generating bindings, building Sherpa-ONNX, then compiling the SDK.

**Suggested fix:** publish the macOS arm64 wheel first. CI already builds and tests one in the
`python-macos` job, so a pre-release on PyPI or a wheel on GitHub Releases would remove most of the setup.

## 2. The hosted docs have no Python section

`docs.runanywhere.ai/llms.txt` lists 28 pages each for Swift, Kotlin, Flutter, React Native, Web and
Electron, and none for Python. The Python docs are only in `bindings/python/README.md`.

**Suggested fix:** add a Python section, or at least one page linking to that README.

## 3. RAG answers lose the document's metadata

`session.search()` returns each match with its metadata. `session.query()` and `query_stream()` do not:
their `result.sources` have an empty `metadata`, so there is no way to say which page an answer came from.

- `RAGBackend::query` in `core/src/features/rag/rag_backend.cpp` copies only id, score, text and source.
- `_match()` in `runanywhere/_rag_bridge.py` then drops `chunk_id` and `source_document` as well.

This app works around it by calling `search()` and passing the passages to `ra.llm.generate_stream()`.

**Suggested fix:** copy the metadata in the query path the way `search` does, and add `chunk_id` and
`source_document` to `Match`. A "cite your sources" example in the README would show it off well.

## 4. `RagConfig.persist_path` is accepted and ignored

It is documented as a persistence setting, but `build_config()` never reads it, and
`capabilities().rag.persistent` is hardcoded to `False`. The README promises that an option the bridge cannot
carry "raises rather than being silently ignored", so this one breaks that promise.

**Suggested fix:** raise `NOT_IMPLEMENTED` when it is set, or remove it until it works.

## 5. Python crashes on exit unless `ra.reset()` is called

A script that generates text and then simply ends aborts with exit code 134, inside
`ggml_metal_device_free`. Calling `ra.reset()` first avoids it. The quick start in the README does not call
`reset()`, and only mentions it as a way to unload models.

**Suggested fix:** register the cleanup with `atexit` inside `initialize()`. This app does that itself.

## 6. The Sherpa-ONNX build is slow by default, and needed even without speech

`download-sherpa-onnx.sh` compiles with 2 jobs unless `RAC_BUILD_JOBS` is set, which the README does not
mention. The script needs `cmake` on the PATH, and the README's install commands do not install it. An app
that only uses chat and RAG still has to build the speech library.

**Suggested fix:** default to the number of cores, mention `pip install cmake`, and offer a build without speech.

## 7. Chat history does not use the model's chat template

For more than one turn, `_transcript()` in `runanywhere/api/_common.py` joins the messages into plain
`User: ... Assistant: ...` text and sends that as a single user message. It works, but small models follow
their own chat format better. The README describes multi-turn as "a list of messages" without saying this.

**Suggested fix:** pass the messages through (`LLMGenerateRequest` already has a repeated `messages`
field), or document the current behaviour.

## 8. Smaller things

- `RagDocument(metadata=...)` and `RagConfig` are not in the README's RAG section. They are what makes page
  citations possible, and they only turn up in the source and the example script.
- The README does not list the generation options the Python bridge rejects: `seed`, `min_p`,
  `frequency_penalty`, `presence_penalty` and `repetition_penalty`.
- `PACKAGING.md` checks the RAG install with `from runanywhere.rag import RagSession`. That raises
  `ModuleNotFoundError`, because the package has no `rag` module.
- `RUNANYWHERE_HOME` does not move the models. The README says it changes "where models and state are
  cached", but `models_root()` in `download.py` always uses `~/.runanywhere/models`.
- `session.stats().document_count` returns the number of chunks. Five documents reported as 10. `make_stats()`
  in `rac_rag_proto_abi.cpp` fills both fields from the same number.
- The SDK prints many native log lines by default. `RUNANYWHERE_LOG_LEVEL=error` quiets most of them, but it
  is only mentioned in a comment in `native/module.cpp`.

## What worked well

- `initialize()`, then a namespace per job, is easy to pick up. The README's names matched the real API.
- Streaming worked first time, and the events carry useful metrics.
- Model downloads by short id, cached and resumable, meant no model handling code in this app.
- Retrieval needed no extra vector database or embedding library.

## Web SDK

Written while building [`voice/`](voice/) against the npm packages at 0.20.27, in Chrome 159 on macOS.

### 1. Speech does not load without a usable GPU

With no WebGPU, or with `acceleration: 'cpu'`, loading a speech-to-text, text-to-speech or voice detection
model fails:

> `session_env.EnvCreatedWithGlobalThreadPools() was false`

The speech sessions expect ONNX Runtime's global thread pool. `shared_ort()` in
`runtimes/onnxrt/rac_runtime_onnxrt.cpp` creates it, but on the CPU path nothing calls that before Sherpa-ONNX
starts. On the GPU path the WebGPU probe happens to call it. This matters most on budget phones, where a usable
GPU is least certain.

This app works around it by loading a 250-byte ONNX model first, which goes through `shared_ort()`.

**Suggested fix:** create the shared environment in `ONNX.register()` on every path, and run the speech tests once
with WebGPU disabled.

### 2. On CPU, `llm.generateStream` does not stream

Every text event arrives when generation ends. For a 13-token answer, the first text came after 1,272 ms of
1,273 ms. The native call blocks the worker, so nothing can be delivered until it returns. With WebGPU it streams
properly. A voice app on CPU therefore cannot start speaking early, so this one keeps CPU answers to one sentence.

**Suggested fix:** send each token from inside the native callback, and mention the difference in the docs until then.

### 3. `models.load` offers options it rejects

`LoadOptions` has `contextLength` and `threads`, but passing `contextLength` throws "have no field on ModelLoadRequest".
The error also suggests setting them on `register()`, where `LlamaCPP.register` has neither.

**Suggested fix:** remove them from the web types until they work.

### 4. Smaller things

- In development mode, telemetry has no server to send to, so nothing leaves the device. It still retries and logs
  dozens of warnings, which looks alarming in an app that promises privacy.
- The README's Vite setup does not mention that the engine `.js` and `.wasm` files must also be copied next to the
  bundle under their original names. The example's `vite.config.ts` does it.
- There is no offline guide. Models are kept on the device, but the page and engines need a service worker before
  the app opens in airplane mode. `voice/public/sw.js` is a short one.

### What worked well

- Hearing, thinking and speaking came from one SDK, with matching names for each step.
- With a GPU, the whole loop ran in a browser tab with no native code.

### Getting the web download from 400 MB to 149 MB

Measured on an M5 Mac in Chrome, SDK 0.20.27. Clips are computer voices: American, British and Indian English.

- **Hearing, 104 to 14 MB:** the SDK also takes NeMo CTC models if the id contains `ctc`. Over half of the 46 MB
  Conformer small file is a true/false table that gzip reduces to almost nothing. It got 58 of 80 clips exactly right.
  The medium one got 64 but is 17 MB bigger. Whisper tiny was better at names.
- **Thinking, 229 to 121 MB:** LFM2.5 230M answers simple questions nearly as well as 350M. 55 MB of its 149 MB file is a
  table with a row for each token, so `pack_answers.py` keeps the 33,500 of 65,536 that English uses most. All other
  weights are the official ones, byte for byte. On nine Wikipedia articles, 98.7% or more of the tokens were kept.
- **Tried and dropped:** the 111 MB IQ3_XXS version said the moon is 1.52 km away. SmolLM2 135M could not say how many
  days are in a week.
- **Speaking, 67 to 15 MB:** the ready-made int8 Piper voice is small but 5 to 7 times slower in the browser, and the
  fp16 one does not load. `pack_voice.py` stores 8-bit weights that turn back into normal ones at load, so speed is unchanged.
- Closing the page mid-download can leave an unpacked archive incomplete while the SDK lists it as downloaded. The app
  downloads a model again if it fails to load.
