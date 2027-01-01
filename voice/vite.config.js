import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { defineConfig } from 'vite';

const root = import.meta.dirname;
const sdk = path.join(root, 'node_modules/@runanywhere');
const sdkVersion = JSON.parse(fs.readFileSync(path.join(sdk, 'web/package.json'))).version;

// The SDK's engines start workers under their original file names, so each
// .js/.wasm pair has to sit next to the bundle un-hashed.
const engines = [
  ['web', 'racommons'],
  ['web-llamacpp', 'racommons-llamacpp'],
  ['web-llamacpp', 'racommons-llamacpp-webgpu'],
  ['web-onnx', 'racommons-onnx-sherpa'],
  ['web-onnx', 'racommons-onnx-sherpa-webgpu'],
];

function listFiles(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full, base) : path.relative(base, full);
  });
}

/** Copy the engines and fill in the service worker's file list. */
function offlineBuild() {
  return {
    name: 'offline-build',
    apply: 'build',
    writeBundle({ dir }) {
      for (const [pkg, name] of engines) {
        for (const ext of ['js', 'wasm']) {
          fs.copyFileSync(path.join(sdk, pkg, 'wasm', `${name}.${ext}`), path.join(dir, 'assets', `${name}.${ext}`));
        }
      }
      // Engines are large and only one variant is used, so they are cached on first use.
      const shell = listFiles(dir).filter((file) => file !== 'sw.js' && !/racommons|\.wasm$|^models\//.test(file)).sort();
      const hash = createHash('sha256');
      for (const file of shell) hash.update(file).update(fs.readFileSync(path.join(dir, file)));
      const swPath = path.join(dir, 'sw.js');
      fs.writeFileSync(swPath, fs.readFileSync(swPath, 'utf8')
        .replace('__SHELL__', JSON.stringify(['/', ...shell.filter((f) => f !== 'index.html').map((f) => `/${f}`)]))
        .replace('__BUILD__', hash.digest('hex').slice(0, 12))
        .replace('__SDK__', sdkVersion));
    },
  };
}

// Without these two headers the browser disables the threads the SDK needs.
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

// The SDK imports its CommonJS message definitions one file at a time. The dev
// server only converts the ones it is told about.
const proto = path.join(sdk, 'proto-ts/dist');
const protoModules = listFiles(proto)
  .filter((file) => file.endsWith('.js'))
  .map((file) => `@runanywhere/proto-ts/${file.slice(0, -3)}`);

export default defineConfig({
  plugins: [offlineBuild()],
  assetsInclude: ['**/*.wasm'],
  optimizeDeps: {
    exclude: ['@runanywhere/web', '@runanywhere/web-llamacpp', '@runanywhere/web-onnx'],
    include: ['@runanywhere/proto-ts', ...protoModules],
  },
  resolve: { dedupe: ['@runanywhere/proto-ts'] },
  server: { port: 5180, strictPort: true, headers },
  preview: { port: 5180, strictPort: true, headers },
});
