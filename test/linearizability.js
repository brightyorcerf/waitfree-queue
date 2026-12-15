'use strict';
// Records many small concurrent histories per queue kind and checks each one is
// linearizable w.r.t. a sequential FIFO queue (Wing & Gong 1993 style search).
// Usage: node test/linearizability.js [trials=3000] [threads=4] [opsPerThread=5]
const { Worker, isMainThread, workerData } = require('worker_threads');
const { createShared, KINDS, EMPTY } = require('../src/queues');

const F = 5; // history record: kind(1 enq, 0 deq), value, result, invoke stamp, response stamp

if (!isMainThread) {
  const { kind, queues, ctl, hist, T, K, tid } = workerData;
  const C = new Int32Array(ctl), H = new Int32Array(hist);
  let seed = 0x9e3779b9 ^ (tid * 7919);
  const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
  const spin = n => { let x = 0; for (let i = 0; i < n; i++) x += i; return x; };
  for (let r = 0; r < queues.length; r++) {
    const q = KINDS[kind](queues[r], workerData.L, tid);
    Atomics.add(C, 1 + r, 1);                          // per-trial barrier
    while (Atomics.load(C, 1 + r) < T) ;
    for (let i = 0; i < K; i++) {
      const at = ((r * T + tid) * K + i) * F, isEnq = rnd() % 2;
      const v = tid * K + i;
      spin(rnd() % 64);
      H[at] = isEnq; H[at + 1] = v;
      H[at + 3] = Atomics.add(C, 0, 1);
      H[at + 2] = isEnq ? (q.enq(v), 0) : q.deq();
      H[at + 4] = Atomics.add(C, 0, 1);
    }
  }
  return;
}

// Wing-Gong: repeatedly pick an op that could take effect first (invoked before every
// pending op's response), apply it to a sequential queue, backtrack on mismatch.
function linearizable(ops) {
  const n = ops.length, full = (1 << n) - 1, seen = new Set();
  function dfs(mask, queue) {
    if (mask === full) return true;
    const key = mask + ':' + queue.join(',');
    if (seen.has(key)) return false;
    seen.add(key);
    let minRes = Infinity;
    for (let i = 0; i < n; i++) if (!(mask & (1 << i)) && ops[i].res < minRes) minRes = ops[i].res;
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i) || ops[i].inv > minRes) continue;
      const o = ops[i];
      if (o.isEnq) {
        if (dfs(mask | (1 << i), [...queue, o.v])) return true;
      } else if (queue.length === 0 ? o.result === EMPTY : o.result === queue[0]) {
        if (dfs(mask | (1 << i), queue.slice(1))) return true;
      }
    }
    return false;
  }
  return dfs(0, []);
}

function runKind(kind, trials, T, K) {
  const queues = [];
  let L;
  for (let r = 0; r < trials; r++) { const s = createShared(T, 40 * K + 16); queues.push(s.sab); L = s.L; }
  const ctl = new SharedArrayBuffer(4 * (trials + 1));
  const hist = new SharedArrayBuffer(4 * trials * T * K * F);
  const workers = [];
  for (let tid = 0; tid < T; tid++) {
    workers.push(new Promise((res, rej) => {
      const w = new Worker(__filename, { workerData: { kind, queues, ctl, hist, T, K, tid, L } });
      w.on('error', rej); w.on('exit', res);
    }));
  }
  return Promise.all(workers).then(() => {
    const H = new Int32Array(hist);
    let bad = 0, firstBad = null;
    for (let r = 0; r < trials; r++) {
      const ops = [];
      for (let t = 0; t < T; t++) for (let i = 0; i < K; i++) {
        const at = ((r * T + t) * K + i) * F;
        ops.push({ isEnq: H[at] === 1, v: H[at + 1], result: H[at + 2], inv: H[at + 3], res: H[at + 4], t });
      }
      if (!linearizable(ops)) { bad++; if (!firstBad) firstBad = ops; }
    }
    return { kind, trials, bad, firstBad };
  });
}

(async () => {
  const [trials = 3000, T = 4, K = 5] = process.argv.slice(2).map(Number);
  // the checker tracks placed ops in a 32-bit mask, so larger histories would give wrong answers
  if (T * K > 30) { console.error('threads x opsPerThread must be <= 30'); process.exit(2); }
  console.log(`linearizability: ${trials} histories x ${T} threads x ${K} ops each`);
  let ok = true;
  for (const kind of ['wf', 'ms', 'lock', 'broken']) {
    const { bad, firstBad } = await runKind(kind, trials, T, K);
    const expectBad = kind === 'broken';
    const pass = expectBad ? bad > 0 : bad === 0;
    ok = ok && pass;
    console.log(`  ${kind.padEnd(6)} non-linearizable histories: ${bad}/${trials}  ${pass ? 'PASS' : 'FAIL'}` +
      (expectBad ? '  (control: a LIFO stack, must be rejected)' : ''));
    if (!expectBad && firstBad) console.log(JSON.stringify(firstBad));
  }
  process.exit(ok ? 0 : 1);
})();
