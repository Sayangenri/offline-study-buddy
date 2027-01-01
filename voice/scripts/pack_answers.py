"""Make the answering model smaller by keeping only the vocabulary English needs.

Over a third of LFM2.5-230M-QAD-Q4_0.gguf is a table with one row for each of its 65,536 tokens, many of them for
other languages and code. This keeps the useful rows as they are and drops the rest. Nothing else in the model
changes, so only the front of the file needs hosting. The app downloads the rest from the official file and joins the two.

    pip install gguf
    python pack_answers.py LFM2.5-230M-QAD-Q4_0.gguf english.txt out/

english.txt is a large sample of ordinary English. The tokens it uses most are kept. This build used part of
https://huggingface.co/datasets/Salesforce/wikitext (wikitext-103-raw-v1).
"""
import re
import sys
from collections import Counter
from pathlib import Path

import numpy as np
from gguf import GGUFReader, GGUFValueType, GGUFWriter

KEEP = 33_500  # tokens
STARTERS = 6_000  # common words to also keep in the form that starts a sentence
NORMAL, CONTROL, USER = 1, 3, 4
# Words people ask a voice assistant about that an encyclopedia sample underrates.
EVERYDAY = """sure explain hello hi thanks sorry okay yes no please photosynthesis chlorophyll evaporation vitamin protein
calories nutritious carrots tomatoes potatoes onions garlic rice noodles chapati curry breakfast lunch dinner recipe
exercise yoga meditation headache fever cough dentist homework algebra geometry fraction multiply equation triangle
volcano earthquake rainbow thunder lightning dinosaur elephant kangaroo butterfly penguin astronaut satellite telescope
computer internet smartphone battery password robot software download india delhi mumbai kolkata chennai bengaluru
hyderabad karnataka kerala hindi bengali tamil rupees cricket football diwali holi nasa python javascript"""
PIECES = re.compile(r"'(?:s|t|re|ve|m|ll|d)\b| ?[^\W\d_]+|\d{1,3}| ?[^\s\w]+|\n+| ")


def byte_letters() -> dict[int, str]:
    """The tokenizer spells every byte as one printable character. This is the standard GPT-2 table."""
    shown = [*range(33, 127), *range(161, 173), *range(174, 256)]
    hidden = [b for b in range(256) if b not in shown]
    return {b: chr(b) for b in shown} | {b: chr(256 + i) for i, b in enumerate(hidden)}


LETTERS = byte_letters()


def count_tokens(pieces: Counter, merges: list[str]) -> Counter:
    """Count the tokens the model would use for these pieces of text."""
    rank = {tuple(merge.split(" ")): i for i, merge in enumerate(merges)}
    counts = Counter()
    for piece, times in pieces.items():
        parts = [LETTERS[b] for b in piece.encode()]
        while len(parts) > 1:
            best, i = min((rank.get(pair, len(rank)), i) for i, pair in enumerate(zip(parts, parts[1:])))
            if best == len(rank):
                break
            parts[i:i + 2] = [parts[i] + parts[i + 1]]
        for part in parts:
            counts[part] += times
    return counts


def choose(tokens: list[str], types: list[int], merges: list[str], text: str, template: str) -> list[int]:
    index = {token: i for i, token in enumerate(tokens)}
    parents = {}
    for merge in merges:
        left, right = merge.split(" ")
        parents.setdefault(left + right, (index[left], index[right]))

    keep = {i for i, (token, kind) in enumerate(zip(tokens, types))
            if (kind in (CONTROL, USER) and "reserved" not in token) or (kind == NORMAL and (len(token) == 1 or re.fullmatch("[0-9]{2,3}", token)))}

    def add(i: int) -> None:  # a token is only reachable if the pieces it is merged from exist too
        if i not in keep:
            keep.add(i)
            for parent in parents.get(tokens[i], ()):
                add(parent)

    pieces = Counter(PIECES.findall(text))
    # "Why" at the start of a message is a different token from " why", and rare in an encyclopedia.
    common = [piece.strip() for piece, _ in pieces.most_common(STARTERS)]
    for word in common + EVERYDAY.split():
        for form in (word, word.capitalize(), f" {word}", f" {word.capitalize()}"):
            pieces[form] += 1_000
    for piece in PIECES.findall(f"{template}\nsystem\nuser\nassistant\n"):
        pieces[piece] += 1_000_000  # the chat format must survive exactly
    for token, _ in count_tokens(pieces, merges).most_common():
        if len(keep) >= KEEP:
            break
        if token in index:
            add(index[token])
    return sorted(keep)


def main(source: Path, sample: Path, out: Path) -> None:
    model = GGUFReader(source)
    tokens, types, merges = (model.fields[f"tokenizer.ggml.{k}"].contents() for k in ("tokens", "token_type", "merges"))
    kept = choose(tokens, types, merges, sample.read_text(),
                  model.fields["tokenizer.chat_template"].contents())
    new_id = {old: new for new, old in enumerate(kept)}
    names = {tokens[i] for i in kept}
    changed = {
        "lfm2.vocab_size": len(kept),
        "tokenizer.ggml.tokens": [tokens[i] for i in kept],
        "tokenizer.ggml.token_type": [types[i] for i in kept],
        "tokenizer.ggml.merges": [m for m in merges if {*m.split(" "), m.replace(" ", "")} <= names],
    }

    out.mkdir(parents=True, exist_ok=True)
    head = out / "lfm2.5-230m-english.head"
    writer = GGUFWriter(head, "lfm2")
    for key, field in model.fields.items():
        if key.startswith("GGUF.") or key == "general.architecture":
            continue
        value = changed.get(key, field.contents())
        if key.endswith("_token_id"):
            value = new_id[value]
        sub_type = field.types[-1] if field.types[0] == GGUFValueType.ARRAY else None
        writer.add_key_value(key, value, field.types[0], sub_type)

    table, *rest = model.tensors
    assert table.name == "token_embd.weight"
    rows = np.ascontiguousarray(table.data[kept])
    writer.add_tensor_info(table.name, rows.shape, rows.dtype, rows.nbytes, table.tensor_type)
    for tensor in rest:
        writer.add_tensor_info(tensor.name, tensor.data.shape, tensor.data.dtype, tensor.n_bytes, tensor.tensor_type)
    writer.write_header_to_file()
    writer.write_kv_data_to_file()
    writer.write_ti_data_to_file()
    writer.close()
    with head.open("ab") as file:
        for data in (b"", rows.tobytes()):
            file.write(data)
            file.write(bytes(-file.tell() % model.alignment))
    print(f"{len(kept)} tokens. Head: {head.stat().st_size} bytes. "
          f"Then bytes {rest[0].data_offset}-{source.stat().st_size - 1} of {source.name}")


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:4]))
