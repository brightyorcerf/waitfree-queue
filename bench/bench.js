'use strict';
// Enqueue-dequeue pairs benchmark (each thread: enq then deq, repeated).
// Two passes per configuration: throughput (no timing inside the loop) and
// latency (every op timed with performance.now, so absolute numbers include timer cost).
// Usage: node bench/bench.js [pairsPerThread=50000] [reps=5]   -> writes bench/results.json
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const { performance } = require('perf_hooks');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { createShared, KINDS } = require('../src/queues');

if (!isMainThread) {
  const { kind, sab, L, ctl, T, P, tid, timed } = workerData;
  const C = new Int32Array(ctl);
  // JIT warm-up on a private queue so the measured loop runs optimized code
  const w = createShared(1, 8 * 50000);
  const wq = KINDS[kind](w.sab, w.L, 0);
  for (let i = 0; i < 50000; i++) { wq.enq(i); wq.deq(); }

  const q = KINDS[kind](sab, L, tid);
  const lat = timed ? new Float64Array(2 * P) : null;
  Atomics.add(C, 0, 1);
  while (Atomics.load(C, 0) < T) ;
  const start = performance.timeOrigin + performance.now();
  if (!timed) {
    for (let i = 0; i < P; i++) { q.enq(i); q.deq(); }
  } else {
    for (let i = 0, j = 0; i < P; i++) {
      let a = performance.now(); q.enq(i); let b = performance.now(); lat[j++] = b - a;
      a = performance.now(); q.deq(); b = performance.now(); lat[j++] = b - a;
    }
  }
  const end = performance.timeOrigin + performance.now();
  parentPort.postMessage({ start, end, lat }, lat ? [lat.buffer] : []);
  return;
}

function runOnce(kind, T, P, timed) {
  const { sab, L } = createShared(T, kind === 'wf' ? 16 * P : 2 * P);
  const ctl = new SharedArrayBuffer(4);
  return Promise.all(Array.from({ length: T }, (_, tid) => new Promise((res, rej) => {
    const w = new Worker(__filename, { workerData: { kind, sab, L, ctl, T, P, tid, timed } });
    w.on('message', res); w.on('error', rej);
  })));
}

const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
function pct(sorted, p) { return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]; }

(async () => {
  const [P = 50000, reps = 5] = process.argv.slice(2).map(Number);
  const threads = [1, 2, 4, 8, 16], kinds = ['lock', 'ms', 'wf'];
  const out = {
    machine: { cpu: os.cpus()[0].model, logicalCpus: os.cpus().length, node: process.version, os: `${os.type()} ${os.release()}` },
    params: { pairsPerThread: P, reps, workload: 'enqueue-dequeue pairs' },
    throughput: [], latency: [],
  };
  for (const T of threads) for (const kind of kinds) {
    const mops = [];
    for (let r = 0; r < reps; r++) {
      const res = await runOnce(kind, T, P, false);
      const span = Math.max(...res.map(x => x.end)) - Math.min(...res.map(x => x.start));
      mops.push((2 * P * T) / span / 1000);       // ops per ms / 1000 = Mops/s
    }
    const row = { kind, threads: T, mops: median(mops), min: Math.min(...mops), max: Math.max(...mops) };
    out.throughput.push(row);

    const res = await runOnce(kind, T, P, true);
    const all = new Float64Array(2 * P * T);
    res.forEach((x, i) => all.set(x.lat, i * 2 * P));
    all.sort();
    const us = v => +(v * 1000).toFixed(3);
    const lrow = { kind, threads: T, p50: us(pct(all, 0.5)), p99: us(pct(all, 0.99)), p999: us(pct(all, 0.999)), max: us(all[all.length - 1]) };
    out.latency.push(lrow);
    console.log(`${kind.padEnd(4)} T=${String(T).padStart(2)}  ${row.mops.toFixed(2)} Mops/s [${row.min.toFixed(2)}-${row.max.toFixed(2)}]  ` +
      `latency us p50 ${lrow.p50} p99 ${lrow.p99} p99.9 ${lrow.p999} max ${lrow.max}`);
  }
  fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(out, null, 2));
  console.log('-> bench/results.json');
})();
