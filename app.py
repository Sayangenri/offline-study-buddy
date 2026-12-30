"""Offline Study Buddy: one page, one PDF, no cloud. Run with: streamlit run app.py"""

import hashlib
import io
import socket
from contextlib import closing
from pathlib import Path

import streamlit as st

import study_buddy

SAMPLE = Path(__file__).parent / "sample" / "photosynthesis-notes.pdf"

st.set_page_config(page_title="Offline Study Buddy", page_icon="📗")


@st.cache_resource(show_spinner=False)
def start_models():
    bar = st.progress(0, "Loading the models")
    study_buddy.start(
        lambda model, percent: bar.progress(
            percent / 100, f"First run only: downloading {model} ({percent}%)"
        )
    )
    bar.empty()


def network_connected():
    """True when this machine has a route out. Connecting a UDP socket sends nothing."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("192.0.2.1", 9))  # reserved documentation address
            return True
        except OSError:
            return False


@st.fragment(run_every=2)
def offline_badge():
    if network_connected():
        st.badge("Running offline", icon=":material/check_circle:", color="green",
                 help="The models run on this computer. Turn Wi-Fi off and it keeps working.")
    else:
        st.badge("Running offline: network is off", icon=":material/wifi_off:", color="green")


def open_notes(name, data):
    """Index a PDF once, replacing whatever was open before."""
    state = st.session_state
    fingerprint = hashlib.sha256(data).hexdigest()
    if state.notes and state.notes_id == fingerprint:
        return
    with st.spinner(f"Reading {name}"):
        notes = study_buddy.Notes(io.BytesIO(data))
    close_notes()
    state.update(notes=notes, notes_id=fingerprint, notes_name=name)


def close_notes():
    state = st.session_state
    if state.notes:
        state.notes.close()
    state.update(notes=None, messages=[])


def submit():
    st.session_state.pending = st.session_state.question


def show_sources(sources):
    if not sources:
        return
    pages = sorted({p.page for p in sources})
    st.caption("From " + ("page " if len(pages) == 1 else "pages ") + ", ".join(map(str, pages)))
    with st.expander("Show the passages"):
        for passage in sources:
            st.markdown(f"**Page {passage.page}**")
            st.text(passage.text)


state = st.session_state
for key, value in {"messages": [], "notes": None, "uploaded": False, "pending": None}.items():
    state.setdefault(key, value)

st.title("Offline Study Buddy", anchor=False)

try:
    start_models()
except Exception as error:
    st.error(f"Couldn't start the models. The first run needs internet to download them. {error}")
    st.stop()
offline_badge()  # only once everything is on disk

upload = st.file_uploader("Lecture notes (PDF)", type="pdf")
try:
    if upload:
        open_notes(upload.name, upload.getvalue())
    elif state.uploaded:
        close_notes()  # the student removed their PDF
    elif not state.notes and st.button("Use the sample notes"):
        open_notes(SAMPLE.name, SAMPLE.read_bytes())
        st.rerun()
except Exception as error:
    close_notes()
    st.error(f"Couldn't read that PDF. {error}")
state.uploaded = upload is not None

if state.notes:
    count = state.notes.page_count
    st.caption(f"{state.notes_name}, {count} page{'s' if count != 1 else ''} ready")

for message in state.messages:
    with st.chat_message(message["role"]):
        st.markdown(message["text"])
        show_sources(message.get("sources"))

st.chat_input(
    "Ask about your notes" if state.notes else "Ask anything, or add a PDF first",
    key="question",
    on_submit=submit,
    disabled=state.pending is not None,
)
if state.pending:
    question = state.pending
    with st.chat_message("user"):
        st.markdown(question)
    try:
        with st.chat_message("assistant"):
            history = [(m["role"], m["text"]) for m in state.messages]
            passages = state.notes.search(question) if state.notes else None
            with closing(study_buddy.ask(question, history, passages)) as events:
                text = st.write_stream(event.text for event in events if event.is_token)
            sources = study_buddy.supporting(text, passages)
        state.messages += [
            {"role": "user", "text": question},
            {"role": "assistant", "text": text, "sources": sources},
        ]
    finally:
        state.pending = None  # also runs when the answer is interrupted
    st.rerun()
