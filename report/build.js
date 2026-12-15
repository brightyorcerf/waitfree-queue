'use strict';
// Builds report/report.html from bench/results.json + bench/steps-*.json, then prints it to
// report/report.pdf with headless Edge (or Chrome). Usage: node report/build.js
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
const R = JSON.parse(fs.readFileSync(path.join(root, 'bench/results.json'), 'utf8'));
const STEPS = [2, 4, 8, 16].flatMap(t => JSON.parse(fs.readFileSync(path.join(root, `bench/steps-${t}.json`), 'utf8')));
const THREADS = [1, 2, 4, 8, 16];

const tp = (k, t) => R.throughput.find(r => r.kind === k && r.threads === t);
const lt = (k, t) => R.latency.find(r => r.kind === k && r.threads === t);
const sp = (k, t) => STEPS.find(r => r.kind === k && r.threads === t);
const f1 = x => x.toFixed(1), f2 = x => x.toFixed(2);

// ---------- charts (inline SVG, print friendly) ----------
const INK = '#1a1a1a', MUTED = '#6b6b6b', GRID = '#e3e3e3', ACCENT = '#1f5fbf';
const STYLE = { wf: { color: ACCENT, w: 2.6, dash: '', label: 'Wait-free (Kogan–Petrank)' },
                ms: { color: '#555', w: 1.8, dash: '', label: 'Lock-free (Michael–Scott)' },
                lock: { color: '#999', w: 1.8, dash: '5 4', label: 'Mutex' } };

function lineChart({ title, yLabel, kinds, get, log = false, h = 260, xs = THREADS, yMax, endLabelsOnly = false }) {
  const W = 640, x0 = 62, x1 = W - 170, y0 = 34, y1 = h - 40;
  const vals = kinds.flatMap(k => xs.map(t => get(k, t))).filter(v => v > 0);
  const lo = log ? Math.pow(10, Math.floor(Math.log10(Math.min(...vals)))) : 0;
  const hi = yMax || (log ? Math.pow(10, Math.ceil(Math.log10(Math.max(...vals)))) : niceMax(Math.max(...vals)));
  const X = i => x0 + (i / (xs.length - 1)) * (x1 - x0);
  const Y = v => log ? y1 - (Math.log10(v) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo)) * (y1 - y0)
                     : y1 - (v / hi) * (y1 - y0);
  const ticks = log ? range(Math.log10(lo), Math.log10(hi)).map(e => Math.pow(10, e)) : [0, 0.25, 0.5, 0.75, 1].map(f => f * hi);
  let s = `<svg viewBox="0 0 ${W} ${h}" class="chart" role="img" aria-label="${title}">`;
  s += `<text x="${x0}" y="16" class="ct">${title}</text>`;
  for (const v of ticks) s += `<line x1="${x0}" x2="${x1}" y1="${Y(v)}" y2="${Y(v)}" stroke="${GRID}"/><text x="${x0 - 8}" y="${Y(v) + 4}" text-anchor="end" class="ax">${fmt(v)}</text>`;
  xs.forEach((t, i) => s += `<text x="${X(i)}" y="${y1 + 18}" text-anchor="middle" class="ax">${t}</text>`);
  s += `<text x="${(x0 + x1) / 2}" y="${h - 4}" text-anchor="middle" class="ax">threads (8 logical CPUs; 16 = oversubscribed)</text>`;
  s += `<text transform="translate(14 ${(y0 + y1) / 2}) rotate(-90)" text-anchor="middle" class="ax">${yLabel}</text>`;
  s += `<line x1="${X(3)}" x2="${X(3)}" y1="${y0}" y2="${y1}" stroke="#bbb" stroke-dasharray="2 3"/>`;
  const ends = [];
  for (const k of kinds) {
    const st = STYLE[k], pts = xs.map((t, i) => [X(i), Y(get(k, t))]);
    s += `<polyline fill="none" stroke="${st.color}" stroke-width="${st.w}" stroke-dasharray="${st.dash}" points="${pts.map(p => p.join(',')).join(' ')}"/>`;
    pts.forEach(([x, y], i) => {
      s += `<circle cx="${x}" cy="${y}" r="3" fill="${st.color}"/>`;
      if (endLabelsOnly && i < pts.length - 1) return;
      s += `<text x="${i === 0 ? x + 6 : x}" y="${y - 7}" text-anchor="${i === 0 ? 'start' : 'middle'}" class="val" fill="${st.color}">${fmt(get(k, xs[i]))}</text>`;
    });
    ends.push({ k, y: pts.at(-1)[1] });
  }
  ends.sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 16) ends[i].y = ends[i - 1].y + 16;
  for (const e of ends) s += `<text x="${x1 + 12}" y="${e.y + 4}" class="lg" fill="${STYLE[e.k].color}">${STYLE[e.k].label}</text>`;
  return s + '</svg>';
}
function niceMax(v) { const p = Math.pow(10, Math.floor(Math.log10(v))); return Math.ceil(v / p) * p; }
function range(a, b) { const r = []; for (let i = a; i <= b; i++) r.push(i); return r; }
function fmt(v) { return v >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : v >= 10 ? (+v.toFixed(0)).toString() : v >= 1 ? (+v.toFixed(1)).toString() : (+v.toFixed(2)).toString(); }

// ---------- diagrams ----------
function box(x, y, w, h, title, sub, accent) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${accent ? '#e8f0fb' : '#f5f5f5'}" stroke="${accent ? ACCENT : '#999'}" stroke-width="${accent ? 2 : 1}"/>` +
    `<text x="${x + w / 2}" y="${y + 22}" text-anchor="middle" class="bt">${title}</text>` +
    sub.map((l, i) => `<text x="${x + w / 2}" y="${y + 42 + i * 15}" text-anchor="middle" class="bs">${l}</text>`).join('');
}
const ARROW = `<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#555"/></marker></defs>`;
const arrow = (x1, y1, x2, y2, dash) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#555" stroke-width="1.4" ${dash ? 'stroke-dasharray="4 3"' : ''} marker-end="url(#ah)"/>`;

const figHierarchy = `<svg viewBox="0 0 640 140" class="chart" role="img" aria-label="Progress guarantees">${ARROW}
${box(4, 20, 145, 100, 'Blocking', ['a stalled lock holder', 'stops everyone'])}
${box(166, 20, 145, 100, 'Obstruction-free', ['a thread running alone', 'finishes'])}
${box(328, 20, 145, 100, 'Lock-free', ['some thread always', 'finishes; others', 'may starve'])}
${box(490, 20, 146, 100, 'Wait-free', ['every thread finishes', 'in a bounded number', 'of its own steps'], true)}
${arrow(150, 70, 164, 70)}${arrow(312, 70, 326, 70)}${arrow(474, 70, 488, 70)}
<text x="320" y="136" text-anchor="middle" class="bs">stronger guarantee →  (mutex queue · — · Michael–Scott · Kogan–Petrank)</text></svg>`;

function figStructure() {
  let s = `<svg viewBox="0 0 640 250" class="chart" role="img" aria-label="Queue structure">${ARROW}`;
  s += `<text x="10" y="18" class="bt" text-anchor="start">state[ ] (one slot per thread)</text>`;
  ['t0', 't1', 't2'].forEach((t, i) => {
    s += `<rect x="${10 + i * 62}" y="28" width="56" height="30" fill="#f5f5f5" stroke="#999"/><text x="${38 + i * 62}" y="48" text-anchor="middle" class="bs">${t}</text>`;
  });
  s += box(10, 92, 180, 92, 'OpDesc of t1', ['phase = 7, pending = true', 'enqueue = true', 'node = ●'], true);
  s += arrow(100, 58, 100, 90);
  const nodes = [['sentinel', 'deqTid=t2'], ['A', 'enqTid=t0'], ['B', 'enqTid=t2'], ['C (new)', 'enqTid=t1']];
  nodes.forEach(([n, sub], i) => {
    const x = 240 + i * 100;
    s += `<rect x="${x}" y="120" width="80" height="46" rx="4" fill="${i === 3 ? '#e8f0fb' : '#f5f5f5'}" stroke="${i === 3 ? ACCENT : '#999'}"/>` +
      `<text x="${x + 40}" y="139" text-anchor="middle" class="bt">${n}</text><text x="${x + 40}" y="156" text-anchor="middle" class="bs">${sub}</text>`;
    if (i < 3) s += arrow(x + 80, 143, x + 98, 143, i === 2);
  });
  s += `<text x="280" y="96" text-anchor="middle" class="bt">head</text>${arrow(280, 100, 280, 118)}`;
  s += `<text x="480" y="96" text-anchor="middle" class="bt">tail</text>${arrow(480, 100, 480, 118)}`;
  s += `<path d="M150 158 C 200 230, 520 230, 570 168" fill="none" stroke="${ACCENT}" stroke-width="1.4" marker-end="url(#ah)"/>`;
  s += `<text x="360" y="236" text-anchor="middle" class="bs">dashed link = step 1 of t1's enqueue (CAS B.next: null → C); any thread may perform it</text>`;
  return s + '</svg>';
}

function figSteps() {
  let s = `<svg viewBox="0 0 640 190" class="chart" role="img" aria-label="Enqueue and dequeue steps">${ARROW}`;
  const row = (y, label, steps) => {
    s += `<text x="4" y="${y + 30}" class="bt" text-anchor="start">${label}</text>`;
    steps.forEach((st, i) => {
      const x = 88 + i * 138;
      s += box(x, y, 124, 62, st[0], st.slice(1), st.lin);
      if (i < steps.length - 1) s += arrow(x + 124, y + 31, x + 136, y + 31);
    });
  };
  const e1 = ['1. link node', 'CAS last.next', 'null → node']; e1.lin = true;
  row(10, 'enqueue', [['0. announce', 'phase = max+1', 'publish OpDesc'], e1, ['2. mark done', 'CAS state[t]', 'pending → false'], ['3. fix tail', 'CAS tail', 'last → node']]);
  const d2 = ['2. lock head', 'CAS first.deqTid', '−1 → t']; d2.lin = true;
  row(100, 'dequeue', [['1. claim', 'CAS state[t].node', '→ first'], d2, ['3. mark done', 'CAS state[t]', 'pending → false'], ['4. fix head', 'CAS head', 'first → next']]);
  s += `<text x="320" y="186" text-anchor="middle" class="bs">blue = linearization point · every step is idempotent, so any helper can run it for thread t</text>`;
  return s + '</svg>';
}

// ---------- numbers quoted in the text ----------
const slow1 = tp('ms', 1).mops / tp('wf', 1).mops, slow8 = tp('ms', 8).mops / tp('wf', 8).mops;
const msSteps16 = sp('ms', 16).maxLoops, wfSteps16 = sp('wf', 16).maxLoops;
const wfMaxAll = Math.max(...STEPS.filter(r => r.kind === 'wf').map(r => r.maxLoops));
const descs = STEPS.filter(r => r.kind === 'wf').map(r => r.descsPerOp);
const M = R.machine;

const PSEUDO = `enq(v):                                   deq():
  ph ← maxPhase() + 1                       ph ← maxPhase() + 1
  state[me] ← ⟨ph, pending, ENQ, Node(v)⟩    state[me] ← ⟨ph, pending, DEQ, null⟩
  help(ph); helpFinishEnq()                  help(ph); helpFinishDeq()
                                             n ← state[me].node
help(ph):                                    return n = null ? EMPTY : n.next.value
  for t in 0..n−1:
    d ← state[t]
    if d.pending ∧ d.phase ≤ ph:
      d.enqueue ? helpEnq(t, ph) : helpDeq(t, ph)

helpEnq(t, ph):                              helpDeq(t, ph):
  while stillPending(t, ph):                  while stillPending(t, ph):
    last ← tail; next ← last.next               first ← head; last ← tail; next ← first.next
    if last ≠ tail: continue                    if first ≠ head: continue
    if next = null:                             if first = last:
      if stillPending(t, ph) ∧                    if next = null:           ▹ empty
         CAS(last.next, null, state[t].node):       CAS(state[t], cur, ⟨ph, done, DEQ, null⟩)
        helpFinishEnq(); return                   else helpFinishEnq()      ▹ tail lags
    else helpFinishEnq()                        else:
                                                  if state[t].node ≠ first:
helpFinishEnq():                                    CAS(state[t], cur, ⟨ph, pending, DEQ, first⟩)
  last ← tail; next ← last.next                   CAS(first.deqTid, −1, t)
  if next ≠ null:                                 helpFinishDeq()
    t ← next.enqTid; cur ← state[t]
    if last = tail ∧ cur.node = next:        helpFinishDeq():
      CAS(state[t], cur, ⟨cur.phase, done⟩)     first ← head; next ← first.next; t ← first.deqTid
      CAS(tail, last, next)                     if t ≠ −1 ∧ first = head ∧ next ≠ null:
                                                  CAS(state[t], cur, ⟨cur.phase, done, cur.node⟩)
                                                  CAS(head, first, next)`;

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const chartTput = lineChart({ title: 'Michael–Scott is fastest from 2 threads on; wait-free costs about ' + Math.round((slow1 + slow8) / 2) + '× in throughput', yLabel: 'Mops/s (median of ' + R.params.reps + ')', kinds: ['lock', 'ms', 'wf'], get: (k, t) => tp(k, t).mops });
const chartLat = lineChart({ title: '99th-percentile latency per operation', yLabel: 'µs (log scale)', kinds: ['lock', 'ms', 'wf'], get: (k, t) => Math.max(lt(k, t).p99, 0.1), log: true, h: 240, endLabelsOnly: true });
const chartSteps = lineChart({ title: 'Worst single operation: Michael–Scott retries grow with threads, wait-free stays bounded', yLabel: 'max loop iterations in one op (log)', kinds: ['ms', 'wf'], get: (k, t) => sp(k, t).maxLoops, log: true, xs: [2, 4, 8, 16], h: 240 });

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>A Wait-Free MPMC Queue: Implementation, Verification and Evaluation</title>
<style>
@page { size: A4; margin: 20mm 18mm 20mm 18mm; }
body { font-family: "Cambria", "Georgia", "Times New Roman", serif; font-size: 10.6pt; line-height: 1.45; color: ${INK}; max-width: 175mm; margin: 0 auto; }
h1 { font-size: 19pt; line-height: 1.2; text-align: center; margin: 0 0 6pt; }
.authors { text-align: center; font-size: 10.5pt; margin-bottom: 2pt; }
.meta { text-align: center; color: ${MUTED}; font-size: 9pt; margin-bottom: 14pt; }
.abstract { border-top: 1px solid #999; border-bottom: 1px solid #999; padding: 8pt 14pt; margin: 0 0 14pt; font-size: 10pt; }
.abstract b { font-variant: small-caps; letter-spacing: .5px; }
h2 { font-size: 13pt; margin: 16pt 0 6pt; break-after: avoid; }
h3 { font-size: 11pt; margin: 12pt 0 4pt; break-after: avoid; }
p { margin: 0 0 7pt; text-align: justify; hyphens: auto; }
figure { margin: 10pt 0 12pt; break-inside: avoid; }
figcaption { font-size: 9pt; color: #333; margin-top: 4pt; }
figcaption b { color: ${INK}; }
.chart { width: 100%; height: auto; font-family: "Segoe UI", Arial, sans-serif; }
.chart .ct { font-size: 13px; font-weight: 600; fill: ${INK}; }
.chart .ax { font-size: 10.5px; fill: ${MUTED}; }
.chart .val { font-size: 9.5px; font-weight: 600; }
.chart .lg { font-size: 11px; font-weight: 600; }
.chart .bt { font-size: 11.5px; font-weight: 600; fill: ${INK}; }
.chart .bs { font-size: 10px; fill: #444; }
pre { font-family: "Cascadia Mono", Consolas, monospace; font-size: 7.6pt; line-height: 1.35; background: #f7f7f7; border: 1px solid #ddd; padding: 8pt; white-space: pre; overflow: hidden; break-inside: avoid; }
code { font-family: Consolas, monospace; font-size: 9pt; }
table { border-collapse: collapse; width: 100%; font-size: 9.2pt; margin: 6pt 0 10pt; break-inside: avoid; }
th, td { border-bottom: 1px solid #ddd; padding: 3pt 6pt; text-align: right; }
th:first-child, td:first-child { text-align: left; }
thead th { border-bottom: 1.5px solid #555; }
ol.refs { font-size: 9.2pt; padding-left: 18pt; } ol.refs li { margin-bottom: 3pt; }
.qa dt { font-weight: 600; margin-top: 6pt; } .qa dd { margin: 2pt 0 0 0; }
.small { font-size: 9pt; color: ${MUTED}; }
.pb { break-before: page; }
</style></head><body>

<h1>A Wait-Free Multi-Producer Multi-Consumer Queue:<br>Implementation, Verification and Evaluation</h1>
<div class="authors">Tejaansh</div>
<div class="meta">December 2026 · code, tests and raw data: <code>waitfree-queue/</code></div>

<div class="abstract"><b>Abstract.</b> A concurrent object is <i>wait-free</i> if every operation finishes in a bounded number of its own steps, however the other threads are scheduled. Herlihy showed in 1991 that any sequential object has a wait-free implementation, but generic constructions are slow, and practical wait-free data structures remain rare. We implement the wait-free FIFO queue of Kogan and Petrank (PPoPP 2011) on real shared memory (JavaScript <code>SharedArrayBuffer</code> with <code>Atomics</code>, run on OS threads) next to the lock-free Michael–Scott queue and a mutex-protected queue. We add a small descriptor-recycling change that cuts descriptor allocations from about 4 to ${f1(Math.min(...descs))}–${f1(Math.max(...descs))} per operation. We check correctness two ways: a Wing–Gong linearizability checker over 8,000 recorded concurrent histories, validated by showing it rejects a deliberately broken queue, and randomized stress runs of up to 1.6 million operations that check for no lost values, no duplicate values and per-producer FIFO order. All three queues pass. Measuring the longest retry loop of any single operation shows the guarantee directly: as threads grow from 2 to 16, the worst Michael–Scott operation needs ${sp('ms', 2).maxLoops} → ${msSteps16.toLocaleString('en-US')} loop iterations, while the worst wait-free operation stays at or below ${wfMaxAll}. The price is throughput: the wait-free queue is about ${Math.round((slow1 + slow8) / 2)}× slower than Michael–Scott on both 1 and 8 threads, which matches the motivation for later fast-path/slow-path designs.</div>

<h2>1. Introduction</h2>
<p>Queues connect producers to consumers in thread pools, schedulers, logging pipelines and message brokers. A queue protected by a lock is simple, but if the thread holding the lock is preempted, page-faults or crashes, every other thread waits. <i>Lock-free</i> queues such as Michael and Scott's [2] remove the lock: the system as a whole always makes progress. An individual thread can still lose every compare-and-swap (CAS) race and <i>starve</i>. <i>Wait-free</i> algorithms close that gap: every operation of every thread finishes within a bounded number of its own steps. That property matters for real-time systems, for latency-critical services and for fairness between threads.</p>
<p>This project asks a practical question: what does that guarantee cost, and can we observe it? Our contributions are:</p>
<ol>
<li>An implementation of the Kogan–Petrank wait-free queue [3] on real shared memory, with the Michael–Scott queue [2] and a futex-style mutex queue [12] as baselines, all sharing one memory layout so the comparison is fair.</li>
<li><b>Descriptor recycling:</b> a descriptor whose CAS fails was never seen by another thread, so it is reused. This is safe (no ABA) and removes about a third of descriptor allocations.</li>
<li>A verification harness: a Wing–Gong linearizability checker [8] with a negative control, and a stress test with three invariants.</li>
<li>An evaluation of throughput, tail latency, and the <i>maximum loop iterations per operation</i>. That last metric measures progress guarantees directly, instead of inferring them from speed.</li>
</ol>

<h2>2. Background</h2>
<h3>2.1 Progress guarantees</h3>
<p>Figure 1 orders the standard progress conditions [9]. A <i>blocking</i> object can stop every thread if one thread stalls inside a critical section. An <i>obstruction-free</i> object guarantees that a thread running alone finishes. A <i>lock-free</i> object guarantees that some thread finishes in a finite number of system-wide steps. A <i>wait-free</i> object guarantees that <i>every</i> thread finishes in a bounded number of its own steps, regardless of the speed or failure of others.</p>
<figure>${figHierarchy}<figcaption><b>Figure 1.</b> Progress guarantees from weakest to strongest, with the queue used in this study at each level.</figcaption></figure>
<h3>2.2 Consensus and universality</h3>
<p>Herlihy [1] showed that objects can be ranked by their <i>consensus number</i>: the largest number of threads for which the object can solve wait-free consensus. Read/write registers have consensus number 1, so they cannot build a wait-free queue for two or more dequeuers. CAS has consensus number ∞, and with it <i>any</i> sequential object has a wait-free implementation, through a universal construction in which threads agree on a log of operations and help each other apply it. The construction is general but copies or replays state, which makes it impractical. Specialized algorithms such as Kogan–Petrank exist to make wait-freedom fast.</p>
<h3>2.3 Linearizability</h3>
<p>Our correctness criterion is linearizability [7]: every operation appears to take effect atomically at some point (its <i>linearization point</i>) between its invocation and its response, and the resulting sequential order is a legal FIFO history.</p>

<h2>3. Related Work</h2>
<p><b>Lock-free queues.</b> Michael and Scott [2] give the classic lock-free linked-list queue: enqueuers CAS a node onto <code>tail.next</code> and then swing <code>tail</code>; dequeuers CAS <code>head</code> forward. A thread that keeps losing these CAS races may retry indefinitely. Morrison and Afek's LCRQ [10] uses fetch-and-add (FAA) on ring buffers to avoid CAS contention.</p>
<p><b>Wait-free queues.</b> Kogan and Petrank [3] built the first practical wait-free MPMC queue. It extends the Michael–Scott list with <i>phases</i> (a priority on operations, like the numbers in Lamport's bakery algorithm) and <i>helping</i>: before finishing its own operation, a thread completes every pending operation with an equal or smaller phase. In follow-up work [4] they proposed <i>fast-path/slow-path</i>: run the cheap lock-free algorithm and switch to the wait-free helping path only after repeated failures, which brought wait-free performance close to lock-free. Timnat and Petrank [5] generalized this into an automatic transformation from a normalized lock-free data structure to a wait-free one, with wait-free linked lists, skiplists and trees only a few percent slower than their lock-free versions. Yang and Mellor-Crummey [6] gave a wait-free queue built on FAA that outperforms earlier queues without the wait-free guarantee. Ramalhete and Correia's Turn queue [11] adds wait-free memory reclamation, and Naderibeni and Ruppert [13] give a wait-free queue with polylogarithmic step complexity.</p>
<p><b>Memory reclamation.</b> In unmanaged languages, freeing a node another thread may still read causes use-after-free and ABA errors. Hazard pointers [14] are the standard lock-free solution, and [11] extends this to wait-free reclamation. Section 6 explains how we avoid the problem.</p>

<h2>4. The Algorithm</h2>
<p>The queue is a singly linked list with a sentinel, as in Michael–Scott, plus a shared array <code>state[n]</code> that holds one immutable <i>operation descriptor</i> (OpDesc) per thread (Figure 2). An OpDesc records the operation's phase, whether it is still pending, whether it is an enqueue, and a node pointer. To start an operation, a thread picks <code>phase = max(all phases) + 1</code> and publishes a new OpDesc in its own slot. It then calls <code>help(phase)</code>, which scans <code>state</code> and runs every pending operation whose phase is ≤ its own, including its own. A descriptor is never modified. A state change is a CAS that swaps in a fresh descriptor.</p>
<figure>${figStructure()}<figcaption><b>Figure 2.</b> Shared state. Each thread announces its operation in <code>state[t]</code>. Nodes record their enqueuer (<code>enqTid</code>) and the dequeuer that claimed them (<code>deqTid</code>), so any helper can finish another thread's operation.</figcaption></figure>
<p>Every operation is split into small CAS steps (Figure 3). Each step is guarded by enough checks that a helper can run it on another thread's behalf, and a step that has already been done fails harmlessly. An enqueue first links its node after the last node (the linearization point), then marks its descriptor done, then swings <code>tail</code>. A dequeue first records the current head in its descriptor, then <i>locks</i> that head by CASing its <code>deqTid</code> field from −1 to its thread id (the linearization point), then marks itself done and swings <code>head</code>. The returned value is in the node after the old head. Listing 1 gives the full algorithm.</p>
<figure>${figSteps()}<figcaption><b>Figure 3.</b> Step sequences of the two operations. Because the steps are idempotent, several helpers can run the same operation without duplicating it.</figcaption></figure>
<figure><pre>${esc(PSEUDO)}</pre><figcaption><b>Listing 1.</b> The Kogan–Petrank queue, following [3]; <code>stillPending(t, ph)</code> ≡ <code>state[t].pending ∧ state[t].phase ≤ ph</code>; <code>cur</code> = the descriptor read before the CAS. Our implementation is <code>src/queues.js</code>.</figcaption></figure>

<h2>5. Correctness</h2>
<h3>5.1 Linearization points</h3>
<p><b>Enqueue</b> takes effect at the successful <code>CAS(last.next, null, node)</code>. Nodes are appended only at the true end of the list, and the CAS succeeds at most once per node: it requires <code>stillPending</code>, and a completed node is already in the list, so <code>last.next</code> is no longer null. <b>Non-empty dequeue</b> takes effect at the successful <code>CAS(first.deqTid, −1, t)</code>. <code>head</code> moves past a node only after its <code>deqTid</code> is set, so when that CAS succeeds, <code>first</code> is still the head and the value returned (in <code>first.next</code>) is the oldest one in the queue. <b>Empty dequeue</b> takes effect when it reads <code>first = last</code> and <code>first.next = null</code>, which is confirmed by re-reading <code>tail</code> before its descriptor is completed.</p>
<h3>5.2 Wait-freedom (proof sketch)</h3>
<p>Let operation <i>O</i> of thread <i>i</i> announce phase <i>p</i>. (a) Every operation that reads the phases after <i>O</i> is announced picks a phase greater than <i>p</i>, and before it can return, its <code>help</code> call runs <i>O</i> until <i>O</i> is no longer pending. So once <i>O</i> is announced, each other thread can complete at most a bounded number of operations (the one in progress, plus at most one more) before it is forced to help <i>O</i>. (b) Every iteration of <code>helpEnq</code>/<code>helpDeq</code> for <i>O</i> that does not finish <i>O</i> witnesses a change to the list: a node appended, <code>tail</code> or <code>head</code> swung, or a <code>deqTid</code> claimed. By (a), only O(n) such changes can happen before <i>O</i> completes. So each helping loop runs O(n) iterations, and <code>help</code> scans n slots, which bounds every operation at O(n²) of its own steps. This sketch is for intuition; Kogan and Petrank [3] give the formal proof. Section 7.3 shows the bound empirically.</p>
<h3>5.3 Testing linearizability</h3>
<p>Every operation in a test run records an invocation stamp and a response stamp from a shared atomic counter, which gives a real-time order across threads. The checker [8] does a depth-first search over orders: at each step it may linearize any remaining operation invoked before the earliest pending response, applies it to a sequential FIFO model, and backtracks if a dequeue's result disagrees. Memoization on (completed set, queue contents) keeps the search small. Random spin delays between operations vary the interleavings.</p>
<table><thead><tr><th>Check</th><th>Configuration</th><th>Wait-free</th><th>Michael–Scott</th><th>Mutex</th><th>LIFO stack (control)</th></tr></thead><tbody>
<tr><td>Linearizability (Wing–Gong)</td><td>5,000 histories, 4 threads × 5 ops</td><td>0 violations</td><td>0</td><td>0</td><td><b>4,281</b> rejected</td></tr>
<tr><td>Linearizability (Wing–Gong)</td><td>3,000 histories, 3 threads × 6 ops</td><td>0 violations</td><td>0</td><td>0</td><td><b>2,486</b> rejected</td></tr>
<tr><td>Stress: no loss / no duplicates / per-producer FIFO</td><td>2–16 threads × 100k ops; 8 × 200k</td><td>pass</td><td>pass</td><td>pass</td><td>—</td></tr>
</tbody></table>
<p>The negative control matters. A checker that accepts everything would also report zero violations, so we ran it on a deliberately wrong LIFO "queue". It rejects 83–86% of those histories (the rest happen to be valid FIFO histories too, for example when every dequeue finds the queue empty). The stress test checks invariants that any linearizable FIFO queue must satisfy: after a final drain, every enqueued value is dequeued exactly once, and each consumer sees any one producer's values in increasing order.</p>

<h2>6. Implementation</h2>
<p><b>Platform.</b> Our planned C++17 toolchain could not be installed on the test machine, so we used Node.js ${M.node}. Its <code>worker_threads</code> are real OS threads sharing one <code>SharedArrayBuffer</code>. <code>Atomics.load/store/compareExchange</code> are sequentially consistent, as in C++'s default <code>memory_order_seq_cst</code> [15]. The algorithm is therefore exercised on real parallel hardware with real atomic instructions, not simulated. Records (nodes and descriptors) are 4-integer slots in one <code>Int32Array</code>, and a reference is a slot index, with 0 as null.</p>
<p><b>Memory reclamation.</b> Each thread bump-allocates from its own arena, and nothing is freed while the queue is alive. References are never reused, which rules out ABA on every CAS without hazard pointers, at the cost of memory proportional to the number of operations. This is the same trade-off the original Java implementation [3] gets from garbage collection. A production version needs a reclamation scheme [11, 14] (Section 8).</p>
<p><b>Publication.</b> A new record's fields are written with plain stores, then the record is published by a sequentially consistent atomic (CAS or store). Under the JavaScript memory model, a thread that obtains the reference through <code>Atomics.load</code> sees the initialized fields [15].</p>
<p><b>Descriptor recycling (our change).</b> Every state transition builds a new descriptor, and under contention many helpers build one for the same transition but only one CAS wins. A losing descriptor was never published, so the thread keeps it and refills it on its next allocation. Safety follows because no other thread can hold its reference. Measured across 2–16 threads, this lowered allocations from about 4 to ${f1(Math.min(...descs))}–${f1(Math.max(...descs))} descriptors per operation and fixed arena exhaustion in early benchmark runs.</p>
<p><b>Baselines.</b> The Michael–Scott queue uses the same node arena. The mutex queue uses Drepper's three-state futex mutex [12] (CAS fast path, <code>Atomics.wait/notify</code> to sleep) around a plain linked list. Shared words (<code>head</code>, <code>tail</code>, the lock, each <code>state</code> slot) sit on separate 64-byte cache lines to avoid false sharing.</p>

<h2>7. Evaluation</h2>
<p><b>Setup.</b> ${M.cpu} (4 cores, ${M.logicalCpus} hardware threads), ${M.os}, Node.js ${M.node}. Workload: each thread repeats <i>enqueue then dequeue</i> ${R.params.pairsPerThread.toLocaleString('en-US')} times, the standard pairs benchmark [3, 6]. Every worker first warms the JIT on a private queue, and all workers start together at a barrier. Throughput is the median of ${R.params.reps} runs. Latency comes from a separate run that times every operation with <code>performance.now()</code>, whose own cost is below its resolution of about 0.1 µs on Windows, so sub-microsecond latencies are coarse. Sixteen threads oversubscribe the 8 hardware threads, so the OS must preempt threads in the middle of operations.</p>
<h3>7.1 Throughput</h3>
<figure>${chartTput}
<figcaption><b>Figure 4.</b> Throughput in million operations per second. The dotted line marks the number of hardware threads (8).</figcaption></figure>
<p>On one thread the mutex queue is fastest (${f1(tp('lock', 1).mops)} Mops/s), because an uncontended lock costs one CAS. As soon as two threads contend, it falls to ${f1(tp('lock', 2).mops)} Mops/s, and the lock-free queue leads at every thread count from there on. The wait-free queue is slowest throughout: ${f2(tp('wf', 1).mops)} Mops/s on one thread versus ${f1(tp('ms', 1).mops)} for Michael–Scott. The cause is fixed overhead, not contention. Every operation scans all n phases, scans all n state slots in <code>help</code>, and allocates descriptors, even when no one needs help. This is exactly the cost that the fast-path/slow-path method [4] removes.</p>
<h3>7.2 Tail latency</h3>
<figure>${chartLat}
<figcaption><b>Figure 5.</b> p99 latency of single enqueue or dequeue operations, all threads pooled; it includes timer overhead.</figcaption></figure>
<table><thead><tr><th>Threads</th>${['lock', 'ms', 'wf'].map(k => `<th>${STYLE[k].label.split(' (')[0]} p50 / p99.9 / max (µs)</th>`).join('')}</tr></thead><tbody>
${THREADS.map(t => `<tr><td>${t}</td>${['lock', 'ms', 'wf'].map(k => { const l = lt(k, t); return `<td>${fmt(l.p50)} / ${fmt(l.p999)} / ${fmt(l.max)}</td>`; }).join('')}</tr>`).join('\n')}
</tbody></table>
<p>The mutex queue's tail grows fastest: at 16 threads its p99 is ${fmt(lt('lock', 16).p99)} µs, because a thread preempted while holding the lock blocks everyone. The wait-free queue's p99 is higher than Michael–Scott's at every thread count, but from 8 threads on it is lower than the mutex queue's (${fmt(lt('wf', 16).p99)} vs ${fmt(lt('lock', 16).p99)} µs at 16 threads), because no thread ever waits for a preempted one. The gap to Michael–Scott is expected, because a wait-free bound is on <i>steps</i>, not on <i>wall-clock time</i>. The bounded number of steps is several times larger than a typical lock-free operation, and a preempted thread cannot take any steps at all. The millisecond-scale maxima appear in all three queues and come from OS scheduling and timer interrupts, not from the algorithms.</p>
<h3>7.3 Observing the guarantee: worst-case loop iterations</h3>
<figure>${chartSteps}
<figcaption><b>Figure 6.</b> Largest number of loop iterations any single operation executed, out of every operation in a stress run (100,000 random operations per thread). For the wait-free queue the count includes iterations spent helping other threads.</figcaption></figure>
<p>Throughput and latency mix the algorithm with the scheduler, so we also counted how many loop iterations each individual operation runs. For Michael–Scott that is the CAS retry count, which grew from ${sp('ms', 2).maxLoops} at 2 threads to ${msSteps16.toLocaleString('en-US')} at 16: some operation lost over a thousand races in a row. The lock-free guarantee allows this, and in theory the count has no bound. For the wait-free queue, the worst operation never needed more than ${wfMaxAll} iterations, including the work of helping others, and the count stopped growing beyond 8 threads. This is the wait-free property seen directly: no thread can be starved by faster threads, at the price of doing some of their work.</p>

<h2>8. Limitations and Future Work</h2>
<ul>
<li><b>Language.</b> JavaScript adds JIT and bounds-check overhead, and <code>Atomics</code> are sequentially consistent only, so weaker and cheaper orderings cannot be tested. Absolute numbers will differ in C++, though the relative behaviour should carry over. A C++17 port is the natural next step.</li>
<li><b>No memory reclamation.</b> Memory grows with the number of operations. Integrating hazard pointers [14] or a wait-free scheme [11] while keeping the whole queue wait-free is the main gap before production use.</li>
<li><b>Fixed thread count and 32-bit phases.</b> The thread count n is fixed when the queue is created, and phases overflow after 2³¹ operations. A 64-bit phase removes the second limit.</li>
<li><b>Overhead.</b> The O(n) scans in <code>maxPhase</code> and <code>help</code> dominate at low contention. Fast-path/slow-path [4] or an FAA-based design [6] would recover most of the gap to lock-free.</li>
<li><b>Hardware.</b> One 4-core laptop; laptop power management adds run-to-run variance, which is visible in the ranges in <code>bench/results.json</code>. Testing on many-core servers would show scaling beyond 8 hardware threads.</li>
<li><b>Verification.</b> Testing gives evidence, not proof. Model checking the algorithm under a memory model (e.g., with TLA+ or CDSChecker) would strengthen Section 5.</li>
</ul>

<h2>9. Conclusion</h2>
<p>We implemented, verified and measured a wait-free MPMC queue against lock-free and blocking baselines on real parallel hardware. The wait-free queue passed every linearizability and stress check. Its defining property showed up directly: at 16 threads the worst wait-free operation needed at most ${wfSteps16} loop iterations, against ${msSteps16} for the lock-free queue. The guarantee costs about ${Math.round((slow1 + slow8) / 2)}× in throughput in this straightforward form, which explains why later work concentrates on keeping wait-freedom while running a fast path most of the time. Wait-free design is worth that price where starvation is unacceptable. Everywhere else, the right engineering choice is usually a lock-free queue with a wait-free fallback.</p>

<h2>References</h2>
<ol class="refs">
<li>M. Herlihy. Wait-free synchronization. <i>ACM TOPLAS</i> 13(1):124–149, 1991.</li>
<li>M. M. Michael and M. L. Scott. Simple, fast, and practical non-blocking and blocking concurrent queue algorithms. <i>PODC</i>, pp. 267–275, 1996.</li>
<li>A. Kogan and E. Petrank. Wait-free queues with multiple enqueuers and dequeuers. <i>PPoPP</i>, pp. 223–233, 2011.</li>
<li>A. Kogan and E. Petrank. A methodology for creating fast wait-free data structures. <i>PPoPP</i>, pp. 141–150, 2012.</li>
<li>S. Timnat and E. Petrank. A practical wait-free simulation for lock-free data structures. <i>PPoPP</i>, pp. 357–368, 2014.</li>
<li>C. Yang and J. Mellor-Crummey. A wait-free queue as fast as fetch-and-add. <i>PPoPP</i>, 2016.</li>
<li>M. Herlihy and J. Wing. Linearizability: a correctness condition for concurrent objects. <i>ACM TOPLAS</i> 12(3):463–492, 1990.</li>
<li>J. Wing and C. Gong. Testing and verifying concurrent objects. <i>J. Parallel and Distributed Computing</i> 17(1–2):164–182, 1993.</li>
<li>M. Herlihy, N. Shavit, V. Luchangco and M. Spear. <i>The Art of Multiprocessor Programming</i>, 2nd ed. Morgan Kaufmann, 2020.</li>
<li>A. Morrison and Y. Afek. Fast concurrent queues for x86 processors. <i>PPoPP</i>, 2013.</li>
<li>P. Ramalhete and A. Correia. POSTER: A wait-free queue with wait-free memory reclamation. <i>PPoPP</i>, 2017.</li>
<li>U. Drepper. Futexes are tricky. Red Hat technical report, 2011.</li>
<li>H. Naderibeni and E. Ruppert. A wait-free queue with polylogarithmic step complexity. <i>PODC</i>, 2023 (arXiv:2305.07229).</li>
<li>M. M. Michael. Hazard pointers: safe memory reclamation for lock-free objects. <i>IEEE TPDS</i> 15(6):491–504, 2004.</li>
<li>Ecma International. <i>ECMAScript Language Specification (ECMA-262)</i>, Memory Model chapter.</li>
</ol>

<h2 class="pb">Appendix A. Reproducing the results</h2>
<pre>node test/linearizability.js 5000 4 5     # Wing–Gong checker incl. negative control
node test/stress.js 16 100000 --save      # loss / duplication / FIFO, writes bench/steps-16.json
node bench/bench.js                       # throughput + latency, writes bench/results.json
node report/build.js                      # regenerates this PDF from the JSON files</pre>

<h2>Appendix B. Questions to expect, with short answers</h2>
<dl class="qa">
<dt>Why isn't the Michael–Scott queue wait-free?</dt><dd>A thread retries its CAS every time another thread wins. Nothing bounds how often that happens, so one thread can starve while others make progress. That is lock-free but not wait-free. Figure 6 shows 1,000+ retries for a single operation.</dd>
<dt>What is helping, and why is it needed?</dt><dd>Threads complete each other's announced operations. Without helping, a slow thread's operation could be overtaken forever. With phases and helping, any operation that starts later must finish yours first.</dd>
<dt>What are phases for?</dt><dd>They order operations like tickets in Lamport's bakery algorithm. A thread helps only operations with phase ≤ its own, so older operations get priority and newer ones cannot overtake them indefinitely.</dd>
<dt>What is the ABA problem, and how do you avoid it?</dt><dd>A CAS succeeds when a location goes A → B → A, even though the state changed in between. It usually happens when memory is freed and reused. We never reuse a reference while the queue lives, so A never comes back. A reused descriptor is one that was never published.</dd>
<dt>Where are the linearization points?</dt><dd>Enqueue: CAS of <code>last.next</code>. Non-empty dequeue: CAS of <code>first.deqTid</code>. Empty dequeue: the read of <code>first.next = null</code> with <code>first = tail</code>. See Section 5.1.</dd>
<dt>Wait-free means fast?</dt><dd>No. It bounds a thread's own steps, not time. Our wait-free queue has lower throughput and higher typical latency. It wins on the <i>worst case</i> per operation, not the average.</dd>
<dt>Why can't you build this from reads and writes only?</dt><dd>A queue with two dequeuers can solve two-thread consensus, and registers have consensus number 1 (Herlihy [1]). You need a primitive like CAS.</dd>
<dt>Is a JavaScript implementation "real" concurrency?</dt><dd>Yes. <code>worker_threads</code> run on separate OS threads in parallel, and <code>Atomics.compareExchange</code> compiles to the hardware's atomic CAS instruction (LOCK CMPXCHG on x86).</dd>
<dt>How do you know your tests can catch bugs?</dt><dd>The same checker rejects thousands of histories from a deliberately broken (LIFO) queue.</dd>
<dt>How would you make it faster?</dt><dd>Fast-path/slow-path [4]: try the Michael–Scott CAS a few times and announce a descriptor only after repeated failures. Or use FAA-based cells [6].</dd>
</dl>
</body></html>`;

const outHtml = path.join(__dirname, 'report.html'), outPdf = path.join(__dirname, 'report.pdf');
fs.writeFileSync(outHtml, html);
// standalone copies for the README: classes inlined, white card so they read in GitHub dark mode too
const svgCss = `<style>text{font-family:"Segoe UI",Arial,sans-serif}.ct{font-size:13px;font-weight:600;fill:${INK}}.ax{font-size:10.5px;fill:${MUTED}}.val{font-size:9.5px;font-weight:600}.lg{font-size:11px;font-weight:600}.bt{font-size:11.5px;font-weight:600;fill:${INK}}.bs{font-size:10px;fill:#444}</style><rect width="100%" height="100%" fill="#fff"/>`;
const docs = path.join(root, 'docs');
fs.mkdirSync(docs, { recursive: true });
for (const [name, svg] of Object.entries({ throughput: chartTput, latency: chartLat, steps: chartSteps, structure: figStructure(), steps_diagram: figSteps() }))
  fs.writeFileSync(path.join(docs, name + '.svg'), svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ').replace(/(<svg[^>]*>)/, '$1' + svgCss));
const browsers = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
const exe = browsers.find(b => fs.existsSync(b));
if (!exe) { console.log('wrote', outHtml, '(no Edge/Chrome found for PDF)'); process.exit(0); }
execFileSync(exe, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', `--print-to-pdf=${outPdf}`, 'file:///' + outHtml.replace(/\\/g, '/')], { stdio: 'ignore' });
console.log('wrote', outHtml, 'and', outPdf);
