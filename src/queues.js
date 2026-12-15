'use strict';
// Three MPMC FIFO queues over one SharedArrayBuffer, usable from worker_threads:
//   wfQueue   - Kogan & Petrank (PPoPP 2011) wait-free queue
//   msQueue   - Michael & Scott (PODC 1996) lock-free queue
//   lockQueue - linked list guarded by a futex-style mutex (Atomics.wait/notify)
// Objects (nodes, operation descriptors) are 4-int records in an Int32Array.
// A reference is the record's index into that array; 0 means null.
// Every thread bump-allocates from its own region and nothing is freed while the
// queue lives, so a reference is never reused and CAS cannot suffer from ABA.

const LINE = 16;          // ints per 64-byte cache line; hot shared words get one each
const EMPTY = -1;         // returned by deq() on an empty queue; values must be >= 0

// node fields
const VAL = 0, NEXT = 1, ENQ_TID = 2, DEQ_TID = 3;
// operation descriptor fields (Kogan-Petrank OpDesc)
const PHASE = 0, PENDING = 1, IS_ENQ = 2, NODE = 3;

// layout: [HEAD][TAIL][LOCK][state[0..n-1]][init region][thread 0 region]...[thread n-1 region]
function makeLayout(nThreads, recordsPerThread) {
  const head = LINE, tail = 2 * LINE, lock = 3 * LINE, state = 4 * LINE;
  const init = state + nThreads * LINE;               // sentinel + n initial descriptors
  const base0 = init + 4 * (nThreads + 1);
  const regionInts = 4 * recordsPerThread;
  return { nThreads, recordsPerThread, head, tail, lock, state, init, base0, regionInts,
           totalInts: base0 + nThreads * regionInts };
}

function createShared(nThreads, recordsPerThread) {
  const L = makeLayout(nThreads, recordsPerThread);
  const sab = new SharedArrayBuffer(L.totalInts * 4);
  const M = new Int32Array(sab);
  // sentinel node, shared by all three queue kinds
  const s = L.init;
  M[s + VAL] = EMPTY; M[s + NEXT] = 0; M[s + ENQ_TID] = -1; M[s + DEQ_TID] = -1;
  M[L.head] = s; M[L.tail] = s;
  // initial descriptors: phase -1, not pending (paper: OpDesc(-1, false, true, null))
  for (let t = 0; t < nThreads; t++) {
    const d = L.init + 4 * (t + 1);
    M[d + PHASE] = -1; M[d + PENDING] = 0; M[d + IS_ENQ] = 1; M[d + NODE] = 0;
    M[L.state + t * LINE] = d;
  }
  return { sab, L };
}

function allocator(M, L, tid) {
  let next = L.base0 + tid * L.regionInts;
  const end = next + L.regionInts;
  return function alloc() {
    if (next >= end) throw new Error(`thread ${tid}: record arena exhausted`);
    const r = next; next += 4; return r;
  };
}

// Fields of a record are written with plain stores before the record is published by a
// seq-cst Atomics op, and are never changed afterwards except DEQ_TID/NEXT (always via
// Atomics). The JS memory model orders those plain stores before the publishing atomic,
// so a thread that obtains the reference through Atomics.load sees initialized fields.

function wfQueue(sab, L, tid, stats) {
  const M = new Int32Array(sab);
  const n = L.nThreads, alloc = allocator(M, L, tid);
  const st = t => Atomics.load(M, L.state + t * LINE);
  // A descriptor whose CAS failed was never visible to another thread, so it is kept
  // and refilled by the next newDesc() instead of allocating (no ABA: it was never published).
  let spare = 0;
  const casState = (t, expect, upd) => {
    if (Atomics.compareExchange(M, L.state + t * LINE, expect, upd) === expect) return true;
    spare = upd;
    return false;
  };
  const head = () => Atomics.load(M, L.head);
  const tail = () => Atomics.load(M, L.tail);
  const next = node => Atomics.load(M, node + NEXT);
  let loops = 0;   // loop iterations in the current operation, for the step-bound measurement

  function newNode(v) {
    const r = alloc(); M[r + VAL] = v; M[r + NEXT] = 0; M[r + ENQ_TID] = tid; M[r + DEQ_TID] = -1; return r;
  }
  function newDesc(phase, pending, isEnq, node) {
    let r = spare;
    if (r) spare = 0;
    else { r = alloc(); if (stats) stats.descs++; }
    M[r + PHASE] = phase; M[r + PENDING] = pending; M[r + IS_ENQ] = isEnq; M[r + NODE] = node; return r;
  }
  function maxPhase() {
    let m = -1;
    for (let t = 0; t < n; t++) { const p = M[st(t) + PHASE]; if (p > m) m = p; }
    return m;
  }
  function isStillPending(t, phase) {
    const d = st(t);
    return M[d + PENDING] === 1 && M[d + PHASE] <= phase;
  }
  // help every operation whose phase is <= ours, including our own
  function help(phase) {
    for (let t = 0; t < n; t++) {
      const d = st(t);
      if (M[d + PENDING] === 1 && M[d + PHASE] <= phase) {
        if (M[d + IS_ENQ] === 1) helpEnq(t, phase); else helpDeq(t, phase);
      }
    }
  }

  function helpEnq(t, phase) {
    while (isStillPending(t, phase)) {
      loops++;
      const last = tail(), nx = next(last);
      if (last !== tail()) continue;
      if (nx === 0) {                                    // tail is really the last node
        if (isStillPending(t, phase)) {
          const node = M[st(t) + NODE];
          if (Atomics.compareExchange(M, last + NEXT, 0, node) === 0) { helpFinishEnq(); return; }
        }
      } else {
        helpFinishEnq();                                 // some enqueue is half done: finish it first
      }
    }
  }
  function helpFinishEnq() {
    const last = tail(), nx = next(last);
    if (nx === 0) return;
    const t = M[nx + ENQ_TID];                           // owner of the appended node
    const cur = st(t);
    if (last === tail() && M[cur + NODE] === nx) {
      casState(t, cur, newDesc(M[cur + PHASE], 0, 1, nx));   // mark owner's enqueue done
      Atomics.compareExchange(M, L.tail, last, nx);           // then swing tail
    }
  }

  function helpDeq(t, phase) {
    while (isStillPending(t, phase)) {
      loops++;
      const first = head(), last = tail(), nx = next(first);
      if (first !== head()) continue;
      if (first === last) {
        if (nx === 0) {                                  // queue empty: complete t's deq with no node
          const cur = st(t);
          if (last === tail() && isStillPending(t, phase)) casState(t, cur, newDesc(M[cur + PHASE], 0, 0, 0));
        } else {
          helpFinishEnq();                               // tail lagging behind an enqueue
        }
      } else {
        const cur = st(t), node = M[cur + NODE];
        if (!isStillPending(t, phase)) break;
        if (first === head() && node !== first) {        // record which head t is trying to remove
          if (!casState(t, cur, newDesc(M[cur + PHASE], 1, 0, first))) continue;
        }
        Atomics.compareExchange(M, first + DEQ_TID, -1, t);   // lock this head for some dequeuer
        helpFinishDeq();
      }
    }
  }
  function helpFinishDeq() {
    const first = head(), nx = next(first);
    const t = Atomics.load(M, first + DEQ_TID);
    if (t === -1) return;
    const cur = st(t);
    if (first === head() && nx !== 0) {
      casState(t, cur, newDesc(M[cur + PHASE], 0, 0, M[cur + NODE]));   // mark owner's deq done
      Atomics.compareExchange(M, L.head, first, nx);                     // then swing head
    }
  }

  function done() { if (stats && loops > stats.maxLoops) stats.maxLoops = loops; }

  return {
    enq(v) {
      loops = 0;
      const phase = maxPhase() + 1;
      Atomics.store(M, L.state + tid * LINE, newDesc(phase, 1, 1, newNode(v)));
      help(phase);
      helpFinishEnq();
      done();
    },
    deq() {
      loops = 0;
      const phase = maxPhase() + 1;
      Atomics.store(M, L.state + tid * LINE, newDesc(phase, 1, 0, 0));
      help(phase);
      helpFinishDeq();
      done();
      const node = M[st(tid) + NODE];
      if (node === 0) return EMPTY;
      return M[next(node) + VAL];                        // value lives in the node after the old head
    },
  };
}

function msQueue(sab, L, tid, stats) {
  const M = new Int32Array(sab), alloc = allocator(M, L, tid);
  const cas = (i, e, u) => Atomics.compareExchange(M, i, e, u) === e;
  let loops = 0;
  const done = () => { if (stats && loops > stats.maxLoops) stats.maxLoops = loops; };
  return {
    enq(v) {
      const node = alloc(); M[node + VAL] = v; M[node + NEXT] = 0;
      for (loops = 1; ; loops++) {
        const last = Atomics.load(M, L.tail), nx = Atomics.load(M, last + NEXT);
        if (last !== Atomics.load(M, L.tail)) continue;
        if (nx === 0) {
          if (cas(last + NEXT, 0, node)) { cas(L.tail, last, node); done(); return; }
        } else {
          cas(L.tail, last, nx);
        }
      }
    },
    deq() {
      for (loops = 1; ; loops++) {
        const first = Atomics.load(M, L.head), last = Atomics.load(M, L.tail), nx = Atomics.load(M, first + NEXT);
        if (first !== Atomics.load(M, L.head)) continue;
        if (first === last) {
          if (nx === 0) { done(); return EMPTY; }
          cas(L.tail, last, nx);
        } else {
          const v = M[nx + VAL];
          if (cas(L.head, first, nx)) { done(); return v; }
        }
      }
    },
  };
}

function lockQueue(sab, L, tid) {
  const M = new Int32Array(sab), alloc = allocator(M, L, tid), lk = L.lock;
  // Drepper, "Futexes Are Tricky", mutex #2: 0 free, 1 locked, 2 locked with waiters
  function lock() {
    let c = Atomics.compareExchange(M, lk, 0, 1);
    if (c === 0) return;
    if (c !== 2) c = Atomics.exchange(M, lk, 2);
    while (c !== 0) { Atomics.wait(M, lk, 2); c = Atomics.exchange(M, lk, 2); }
  }
  function unlock() {
    if (Atomics.sub(M, lk, 1) !== 1) { Atomics.store(M, lk, 0); Atomics.notify(M, lk, 1); }
  }
  return {
    enq(v) {
      const node = alloc(); M[node + VAL] = v; M[node + NEXT] = 0;
      lock(); M[M[L.tail] + NEXT] = node; M[L.tail] = node; unlock();
    },
    deq() {
      lock();
      const first = M[L.head], nx = M[first + NEXT];
      let v = EMPTY;
      if (nx !== 0) { v = M[nx + VAL]; M[L.head] = nx; }
      unlock();
      return v;
    },
  };
}

// Deliberately wrong (LIFO): used only to show the linearizability checker rejects bad queues.
function brokenStack(sab, L, tid) {
  const M = new Int32Array(sab), alloc = allocator(M, L, tid);
  const cas = (i, e, u) => Atomics.compareExchange(M, i, e, u) === e;
  return {
    enq(v) { const node = alloc(); M[node + VAL] = v; for (;;) { const h = Atomics.load(M, L.tail); M[node + NEXT] = h; if (cas(L.tail, h, node)) return; } },
    deq() { for (;;) { const h = Atomics.load(M, L.tail); if (h === L.init) return EMPTY; if (cas(L.tail, h, Atomics.load(M, h + NEXT))) return M[h + VAL]; } },
  };
}

const KINDS = { wf: wfQueue, ms: msQueue, lock: lockQueue, broken: brokenStack };

module.exports = { createShared, KINDS, EMPTY, LINE };
