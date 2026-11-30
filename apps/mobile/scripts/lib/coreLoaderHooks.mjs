// Module hooks that let a plain-Node test import packages/core/src/*.ts.
// core uses extensionless relative imports and TypeScript enums, which Node's
// type stripping can't handle, so core files (only) are resolved with ".ts"
// and transpiled with the project's own TypeScript. Register with
// `register('./coreLoaderHooks.mjs', import.meta.url)`, then import core
// dynamically.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const isCore = (url) => !!url && url.startsWith('file:') && url.includes('/packages/core/src/');

export async function resolve(spec, ctx, next) {
  if (isCore(ctx.parentURL) && spec.startsWith('.') && !/\.[cm]?[jt]s$/.test(spec)) {
    try { return await next(`${spec}.ts`, ctx); } catch { return next(`${spec}/index.ts`, ctx); }
  }
  return next(spec, ctx);
}

export async function load(url, ctx, next) {
  if (isCore(url) && url.endsWith('.ts')) {
    const src = fs.readFileSync(fileURLToPath(url), 'utf8');
    const out = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: fileURLToPath(url),
    });
    return { format: 'module', source: out.outputText, shortCircuit: true };
  }
  return next(url, ctx);
}
