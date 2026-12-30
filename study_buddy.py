"""Everything that talks to the RunAnywhere SDK: models, PDF retrieval, answers."""

import atexit
import os
import re
import threading
from contextlib import closing
from dataclasses import dataclass

import runanywhere as ra
from pypdf import PdfReader
from runanywhere import (
    ChatMessage,
    DownloadEventKind,
    EmbedOptions,
    LlmOptions,
    ModelRef,
    RagConfig,
    RagDocument,
    ReasoningMode,
    ReasoningOptions,
    Role,
)

LLM = "qwen3.5-2b"  # about 1.2 GB, Apache 2.0
EMBEDDER = "minilm"  # about 90 MB
MIN_SUPPORT = 0.35  # a passage scoring below this (0 to 1) is not a source

CHAT_PROMPT = "You are a friendly study buddy. Answer clearly in a few short sentences."
NOTES_PROMPT = (
    "You are a study buddy. Answer the student's question using only the passages from "
    "their lecture notes. Use two or three short sentences. If the passages do not contain "
    "the answer, reply exactly: I couldn't find that in your notes."
)
NOT_FOUND = "couldn't find that in your notes"

_one_at_a_time = threading.Lock()  # the SDK runs one generation per model


@dataclass
class Passage:
    page: int
    text: str


def start(on_progress=lambda label, percent: None):
    """Bring the SDK up. The network is used only if a model is not on disk yet."""
    os.environ.setdefault("RUNANYWHERE_LOG_LEVEL", "error")
    ra.initialize()
    atexit.register(ra.reset)  # without this the native library aborts when Python exits
    for model_id in (LLM, EMBEDDER):
        if ra.models.get(model_id).downloaded:
            continue
        for event in ra.models.download(model_id):
            if event.kind == DownloadEventKind.PROGRESS:
                on_progress(model_id, event.percent)
    ra.models.load(LLM)


def read_pages(pdf):
    """Return [(page number, text)] for every page that has selectable text."""
    pages = []
    for number, page in enumerate(PdfReader(pdf).pages, start=1):
        text = re.sub(r"\s+", " ", page.extract_text() or "").strip()
        if text:
            pages.append((number, text))
    return pages


class Notes:
    """One PDF, indexed by the SDK's own RAG session."""

    def __init__(self, pdf):
        pages = read_pages(pdf)
        if not pages:
            raise ValueError("No selectable text in this PDF. Scanned pages need OCR first.")
        self.page_count = len(pages)
        # No LLM here: the session only retrieves, and ra.llm writes the answer.
        self._session = ra.rag.open(
            ModelRef(EMBEDDER), config=RagConfig(top_k=4, chunk_size=160, chunk_overlap=32)
        )
        try:
            # One document per page, so every chunk remembers which page it came from.
            self._session.ingest(
                [RagDocument(text, {"page": str(n)}, id=f"page-{n}") for n, text in pages]
            )
        except Exception:
            self.close()
            raise

    def search(self, question):
        return [Passage(int(m.metadata["page"]), m.text) for m in self._session.search(question)]

    def close(self):
        self._session.close()


def ask(question, history=(), passages=None):
    """Stream an answer as SDK events, grounded in `passages` when there are any."""
    if passages is None:
        messages = [ChatMessage(Role.SYSTEM, CHAT_PROMPT)]
        messages += [ChatMessage(Role[role.upper()], text) for role, text in history]
        messages.append(ChatMessage(Role.USER, question))
    else:
        context = "\n\n".join(f"[Page {p.page}] {p.text}" for p in passages)
        messages = [
            ChatMessage(Role.SYSTEM, NOTES_PROMPT),
            ChatMessage(Role.USER, f"Passages:\n{context}\n\nQuestion: {question}"),
        ]
    options = LlmOptions(
        model=LLM,
        max_output_tokens=300,
        temperature=0.0,  # same question, same answer
        reasoning=ReasoningOptions(mode=ReasoningMode.OFF),  # answer straight away
    )
    with _one_at_a_time, closing(ra.llm.generate_stream(messages, options)) as events:
        yield from events


def supporting(answer, passages):
    """The passages that back up `answer`, best first. Empty when nothing was found.

    Search always returns its top matches, relevant or not. Each passage is scored against the
    finished answer on meaning (embeddings) and shared words, and only close scores are cited.
    """
    if not passages or NOT_FOUND in answer.replace("\u2019", "'"):
        return []
    vectors = ra.embeddings.embed(
        [answer] + [p.text for p in passages], EmbedOptions(model=EMBEDDER)
    )
    target, *rest = (v.vector for v in vectors)
    words = _words(answer)
    scored = []
    for passage, vector in zip(passages, rest):
        shared = len(words & _words(passage.text)) / max(1, len(words))
        scored.append(((float(target @ vector) + shared) / 2, passage))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    best = scored[0][0]
    return [p for score, p in scored if score >= MIN_SUPPORT and score >= best - 0.12]


def _words(text):
    return set(re.findall(r"[a-z0-9-]{4,}", text.lower()))
