"""Shrink a Piper voice for download without slowing it down.

Running 8-bit weights directly is several times slower in the browser. So the weights are only *stored*
as 8-bit. Each one is followed by Cast and Mul, which ONNX Runtime works out once, while loading.

    pip install onnx
    python pack_voice.py vits-piper-en_US-ljspeech-medium out/

The input is the unpacked archive from https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models
"""
import shutil
import sys
import tarfile
import tempfile
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

ESPEAK = ["phondata", "phondata-manifest", "phonindex", "phontab", "intonations", "en_dict"]  # English only


def shrink(model: onnx.ModelProto) -> onnx.ModelProto:
    graph = model.graph
    nodes, tensors = [], []
    for tensor in graph.initializer:
        weight = numpy_helper.to_array(tensor)
        if tensor.data_type != TensorProto.FLOAT or weight.ndim < 2 or weight.size < 2048:
            tensors.append(tensor)
            continue
        # One scale per slice along the first axis keeps quiet channels accurate.
        scale = np.abs(weight).max(axis=tuple(range(1, weight.ndim)), keepdims=True) / 127
        scale = np.where(scale == 0, 1, scale).astype(np.float32)
        small = np.round(weight / scale).astype(np.int8)
        name = tensor.name
        tensors += [numpy_helper.from_array(small, f"{name}_i8"), numpy_helper.from_array(scale, f"{name}_scale")]
        nodes += [
            helper.make_node("Cast", [f"{name}_i8"], [f"{name}_f32"], to=TensorProto.FLOAT),
            helper.make_node("Mul", [f"{name}_f32", f"{name}_scale"], [name]),
        ]
    nodes += graph.node
    del graph.initializer[:], graph.node[:]
    graph.initializer.extend(tensors)
    graph.node.extend(nodes)
    onnx.checker.check_model(model)
    return model


def main(source: Path, out: Path) -> None:
    name = f"{source.name}-packed"
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / name
        (root / "espeak-ng-data/lang/gmw").mkdir(parents=True)
        onnx.save(shrink(onnx.load(next(source.glob("*.onnx")))), root / "model.onnx")
        for file in ("tokens.txt", "MODEL_CARD"):
            shutil.copy(source / file, root)
        data = source / "espeak-ng-data"
        for file in ESPEAK:
            shutil.copy(data / file, root / "espeak-ng-data")
        for file in (data / "lang/gmw").glob("en*"):
            shutil.copy(file, root / "espeak-ng-data/lang/gmw")
        shutil.copytree(data / "voices", root / "espeak-ng-data/voices")
        out.mkdir(parents=True, exist_ok=True)
        archive = out / f"{name}.tar.gz"

        def anonymous(info: tarfile.TarInfo) -> tarfile.TarInfo:
            info.uid = info.gid = info.mtime = 0
            info.uname = info.gname = ""
            return info

        with tarfile.open(archive, "w:gz", compresslevel=9) as tar:
            tar.add(root, arcname=name, filter=anonymous)
    print(archive, archive.stat().st_size)


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
