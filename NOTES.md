# Notes on the RunAnywhere docs and Python SDK

Written while building this app against SDK 0.20.37 (commit `2415233`) on an Apple Silicon Mac.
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
