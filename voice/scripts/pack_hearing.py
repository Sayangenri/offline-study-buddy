"""Shrink the hearing model for download. Over half of it is a true/false table that gzip reduces to almost nothing.

The table of position waves, the next biggest part, is stored as 8-bit and turned back into normal numbers at load.

    pip install onnx
    python pack_hearing.py model.int8.onnx tokens.txt out/

The input comes from https://huggingface.co/csukuangfj/sherpa-onnx-nemo-ctc-en-conformer-small
"""
import io
import sys
import tarfile
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

NAME = "nemo-ctc-en-conformer-small-packed"


def main(source: Path, tokens: Path, out: Path) -> None:
    model = onnx.load(source)
    graph = model.graph
    waves = next(t for t in graph.initializer if t.data_type == TensorProto.FLOAT and list(t.dims)[:2] == [1, 9999])
    values, name = numpy_helper.to_array(waves), waves.name
    scale = np.float32(np.abs(values).max() / 127)
    graph.initializer.remove(waves)
    graph.initializer.extend([
        numpy_helper.from_array(np.round(values / scale).astype(np.int8), f"{name}_i8"),
        numpy_helper.from_array(scale, f"{name}_scale"),
    ])
    nodes = list(graph.node)
    del graph.node[:]
    graph.node.extend([
        helper.make_node("Cast", [f"{name}_i8"], [f"{name}_f32"], to=TensorProto.FLOAT),
        helper.make_node("Mul", [f"{name}_f32", f"{name}_scale"], [name]),
        *nodes,
    ])
    onnx.checker.check_model(model)

    out.mkdir(parents=True, exist_ok=True)
    archive = out / f"{NAME}.tar.gz"
    with tarfile.open(archive, "w:gz", compresslevel=9) as tar:
        for file, data in (("model.int8.onnx", model.SerializeToString()), ("tokens.txt", tokens.read_bytes())):
            info = tarfile.TarInfo(f"{NAME}/{file}")
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    print(archive, archive.stat().st_size)


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:4]))
