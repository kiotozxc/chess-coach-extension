#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const PKG = 'stockfish';
const VERSION = '19.0.2';
const FILES = ['stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm'];
const OUT = path.resolve('engine');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stockfish-'));
const tgz = path.join(tmp, 'engine.tgz');
const url = `https://registry.npmjs.org/${PKG}/-/${PKG}-${VERSION}.tgz`;

console.log(`Downloading ${url} ...`);
const res = await fetch(url);
if (!res.ok) throw new Error(`HTTP ${res.status}`);
fs.writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));

execFileSync('tar', ['-xzf', tgz, '-C', tmp,
  ...FILES.map((f) => `package/bin/${f}`),
  'package/Copying.txt']);

fs.mkdirSync(OUT, { recursive: true });
for (const f of FILES) {
  fs.copyFileSync(path.join(tmp, 'package/bin', f), path.join(OUT, f));
  console.log(`installed engine/${f}`);
}
fs.copyFileSync(path.join(tmp, 'package/Copying.txt'),
  path.join(OUT, 'LICENSE-stockfish.txt'));
console.log('done');
