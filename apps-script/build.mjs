import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const output = new URL('../build/apps-script/', import.meta.url);
await mkdir(output, { recursive: true });
const result = await build({
  absWorkingDir: fileURLToPath(new URL('./', import.meta.url)),
  entryPoints: ['./backend/index.ts'],
  bundle: true, format: 'iife', globalName: 'ReparaBackend', platform: 'browser',
  target: 'es2020', minify: false, write: false,
});
const wrappers = `
function doPost(e) { return ReparaBackend.post(e); }
function doGet() { return ReparaBackend.health(); }
function benchmarkReparaAuth() { return ReparaBackend.benchmark(); }
function bootstrapReparaAdmin() { return ReparaBackend.bootstrap(); }
`;
const text = result.outputFiles[0].text + wrappers;
await writeFile(new URL('Backend.js', output), text);
await writeFile(new URL('Backend.txt', output), text);
console.log('Backend compilado sin configuración ni credenciales.');
