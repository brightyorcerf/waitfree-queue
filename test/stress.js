'use strict';
// Large randomized run. Checks, per queue kind:
//  1. no loss / no duplication: every enqueued value is dequeued exactly once (after a final drain)
//  2. per-producer FIFO: each consumer sees any one producer's values in increasing order
// Also reports the largest number of loop iterations any single operation needed.
// Usage: node test/stress.js [threads=8] [opsPerThread=200000] [--save  -> bench/steps-<threads>.json]
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { createShared, KINDS, EMPTY } = require('../src/queues');

if (!isMainThread) {
  const { kind, sab, L, ctl, T, K, tid } = workerData;
  const C = new Int32Array(ctl);
  const stats = { maxLoops: 0, descs: 0 };
  const q = KINDS[kind](sab, L, tid, stats);
  const got = new Int32Array(K);
  let n = 0, seed = 12345 + tid * 101;
  const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
  Atomics.add(C, 0, 1);
  while (Atomics.load(C, 0) < T) ;
  for (let i = 0; i < K; i++) {
    if (rnd() & 1) q.enq(tid * K + i);
    else { const v = q.deq(); if (v !== EMPTY) got[n++] = v; }
  }
  parentPort.postMessage({ got: got.slice(0, n), stats });
  return;
}

function check(kind, T, K, results, drained) {
  const count = new Uint8Array(T * K);
  const errors = [];
  for (const { got } of [...results, { got: drained }]) {
    const lastFrom = new Int32Array(T).fill(-1);
    for (const v of got) {
      if (count[v]++) errors.push(`value ${v} dequeued twice`);
      const p = Math.floor(v / K);
      if (v <= lastFrom[p]) errors.push(`FIFO violated: producer ${p} value ${v} after ${lastFrom[p]}`);
      lastFrom[p] = v;
    }
  }
  return errors;
}

async function runKind(kind, T, K) {
  // +1 thread slot for the main thread's final drain
  const { sab, L } = createShared(T + 1, kind === 'wf' ? 8 * K : 2 * K);
  const ctl = new SharedArrayBuffer(4);
  const t0 = Date.now();
  const results = await Promise.all(Array.from({ length: T }, (_, tid) => new Promise((res, rej) => {
    const w = new Worker(__filename, { workerData: { kind, sab, L, ctl, T, K, tid } });
    w.on('message', res); w.on('error', rej);
  })));
  const ms = Date.now() - t0;
  const q = KINDS[kind](sab, L, T);
  const drained = [];
  for (let v; (v = q.deq()) !== EMPTY;) drained.push(v);
  // which values were enqueued? replay each worker's coin flips
  const enqueued = new Uint8Array(T * K);
  for (let tid = 0; tid < T; tid++) {
    let seed = 12345 + tid * 101;
    for (let i = 0; i < K; i++) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      if ((seed >>> 0) & 1) enqueued[tid * K + i] = 1;
    }
  }
  const errors = check(kind, T, K, results, drained);
  const seen = new Uint8Array(T * K);
  for (const { got } of [...results, { got: drained }]) for (const v of got) seen[v] = 1;
  let lost = 0, phantom = 0;
  for (let v = 0; v < T * K; v++) { if (enqueued[v] && !seen[v]) lost++; if (!enqueued[v] && seen[v]) phantom++; }
  if (lost) errors.push(`${lost} values lost`);
  if (phantom) errors.push(`${phantom} values dequeued but never enqueued`);
  const maxLoops = Math.max(...results.map(r => r.stats.maxLoops));
  const descsPerOp = results.reduce((s, r) => s + r.stats.descs, 0) / (T * K);
  return { kind, ms, errors, maxLoops, descsPerOp, total: T * K };
}

(async () => {
  const [T = 8, K = 200000] = process.argv.slice(2).map(Number);
  console.log(`stress: ${T} threads x ${K} random ops (50% enq / 50% deq)`);
  let ok = true;
  const rows = [];
  for (const kind of ['wf', 'ms', 'lock']) {
    const r = await runKind(kind, T, K);
    rows.push({ kind, threads: T, opsPerThread: K, pass: r.errors.length === 0, maxLoops: r.maxLoops, descsPerOp: r.descsPerOp });
    ok = ok && r.errors.length === 0;
    const extra = kind === 'lock' ? '' : `  max loop iterations in one op: ${r.maxLoops}` +
      (kind === 'wf' ? `  descriptors/op: ${r.descsPerOp.toFixed(2)}` : '');
    console.log(`  ${kind.padEnd(5)} ${r.errors.length ? 'FAIL ' + r.errors.slice(0, 3).join('; ') : 'PASS'}  ${r.ms} ms${extra}`);
  }
  if (process.argv.includes('--save')) require('fs').writeFileSync(require('path').join(__dirname, '..', 'bench', `steps-${T}.json`), JSON.stringify(rows));
  process.exit(ok ? 0 : 1);
})();
