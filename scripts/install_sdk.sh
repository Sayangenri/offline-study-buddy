#!/usr/bin/env bash
# Builds the RunAnywhere Python SDK from source (it is not on PyPI yet) and
# leaves a wheel in ./wheels. Run it once, inside the activated virtualenv.
# Follows bindings/python/README.md#install. macOS on Apple Silicon only.
set -euo pipefail

SDK_COMMIT="24152334681a50bcf95f75f745680f93f087bbbf"  # SDK 0.20.37
SDK_REPO="https://github.com/RunanywhereAI/runanywhere-sdks.git"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SDK="$ROOT/.sdk"

[ "$(uname -s)-$(uname -m)" = "Darwin-arm64" ] || {
  echo "This script covers Apple Silicon Macs. For Linux and Windows see the SDK's PACKAGING.md." >&2
  exit 1
}
[ -n "${VIRTUAL_ENV:-}" ] || { echo "Activate the virtualenv first: source .venv/bin/activate" >&2; exit 1; }

# The SDK scripts default to 2 compile jobs. Use most of the cores, but leave two free.
CORES="$(sysctl -n hw.ncpu)"
JOBS=$(( CORES > 4 ? CORES - 2 : 2 ))
export RAC_BUILD_JOBS="$JOBS" CMAKE_BUILD_PARALLEL_LEVEL="$JOBS"

echo "==> [1/4] Fetching the SDK source at ${SDK_COMMIT:0:7}"
if [ ! -d "$SDK/.git" ]; then
  git init -q "$SDK"
  git -C "$SDK" remote add origin "$SDK_REPO"
fi
git -C "$SDK" fetch -q --depth 1 origin "$SDK_COMMIT"
git -C "$SDK" checkout -q "$SDK_COMMIT"

echo "==> [2/4] Installing build tools into the virtualenv"
python -m pip install -q "cmake>=3.24,<4" ninja "grpcio-tools==1.71.*"

echo "==> [3/4] Generating bindings and building Sherpa-ONNX"
cd "$SDK"
PYTHON_BIN=python ./idl/codegen/generate_all.sh --only python
bash core/scripts/macos/download-sherpa-onnx.sh

echo "==> [4/4] Building and installing the SDK wheel"
python -m pip wheel ./bindings/python --no-deps -w "$ROOT/wheels"
python -m pip install --force-reinstall --no-deps "$ROOT"/wheels/runanywhere-*.whl
python -c "import runanywhere as ra; print('RunAnywhere SDK installed:', ra.__file__)"
