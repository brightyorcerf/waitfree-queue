# waitfree-queue

[![tests](https://github.com/brightyorcerf/waitfree-queue/actions/workflows/test.yml/badge.svg)](https://github.com/brightyorcerf/waitfree-queue/actions/workflows/test.yml)

**A queue where no thread can ever starve, built on real shared memory, checked for correctness and benchmarked against the classics.**

This implements the Kogan–Petrank wait-free queue (PPoPP 2011) with real OS threads and real hardware compare-and-swap, and pits it against the Michael–Scott lock-free queue and a plain mutex. The chart below is the whole point of the project:

<p align="center"><img src="docs/steps.svg" width="720" alt="Worst-case loop iterations per operation: Michael–Scott grows to 1,094 at 16 threads, wait-free stays at or below 20"></p>

That's the *worst single operation* out of hundreds of thousands. With 16 threads hammering the lock-free queue, some unlucky thread lost **1,094 races in a row** before its one enqueue or dequeue got through. On the wait-free queue, no operation ever needed more than **20** loop iterations, and the line goes flat. That flat line is the guarantee. Let me show you where it comes from.

📄 Full write-up with proofs, related work and all the numbers: [`report/report.pdf`](report/report.pdf)

---

## The problem: "lock-free" still lets you starve

Picture the Michael–Scott queue. To enqueue, you look at the last node and try to CAS your node onto its `next` pointer. If someone else got there first, your CAS fails, so you look again and retry.

```
thread A:  read tail → CAS ✗ (B won) → read tail → CAS ✗ (C won) → read tail → CAS ✗ ...
thread B:  read tail → CAS ✓
thread C:            read tail → CAS ✓
```

The *system* always makes progress, because somebody's CAS always wins. That's what **lock-free** promises. But it says nothing about *you*. If you're the slow thread (on a busy core, or just unlucky with timing), you can lose forever. That's what the 1,094 above is.

**Wait-free** is the stronger promise: *every* thread finishes in a bounded number of **its own** steps, no matter what the others do. Here's the ladder:

```
blocking  →  obstruction-free  →  lock-free  →  wait-free
(mutex)                           (Michael–Scott)  (Kogan–Petrank, this repo)
"one stalled      "alone, you        "someone        "everyone
 thread stops      finish"            finishes"       finishes, bounded"
 everyone"
```

Herlihy proved back in 1991 that with CAS you can make *any* data structure wait-free. The catch is that his universal construction is painfully slow. The fun part is making it practical.

## The trick: take a ticket, and help everyone ahead of you

Think of a deli counter. Kogan–Petrank adds two ideas on top of the Michael–Scott linked list:

**1. Phases (the ticket).** Before an operation starts, the thread takes a number: `phase = max(everyone's phase) + 1`. Then it *announces* what it wants to do by writing a small descriptor into its own slot of a shared `state[]` array.

<p align="center"><img src="docs/structure.svg" width="680" alt="state array of per-thread descriptors pointing into the linked list"></p>

**2. Helping (serve everyone ahead of you).** Before doing its own work, a thread walks the whole `state[]` array and *finishes every pending operation with a smaller-or-equal ticket*, including other threads' operations.

Now here's the beautiful part. Say you're slow and you've announced phase 7. Any thread that starts *after* you sees your 7 and takes 8 or higher, so before it can finish anything of its own, it must finish **yours**. Faster threads can't keep cutting in line, because cutting in line means doing your work first. Starvation is impossible by construction.

## The catch: many cooks, one dish

If five threads are all "helping" the same enqueue, how does the node not get inserted five times? Every operation is broken into tiny CAS steps, and each step is **idempotent**: once it has happened, repeating it just fails harmlessly.

<p align="center"><img src="docs/steps_diagram.svg" width="680" alt="enqueue and dequeue broken into CAS steps, linearization points highlighted"></p>

The blue boxes are the **linearization points**, the exact instant the operation "takes effect". For an enqueue, that's the CAS that links the node. Only one helper can win that CAS, and everyone else sees `next != null` and moves on to fixing up the tail. The node stores who it belongs to (`enqTid`), so any helper can find the owner and mark the operation as done.

## Is it actually correct? (Trust, but verify)

Concurrent code that looks right is the most dangerous code there is, so I built two checks.

**A linearizability checker** (Wing & Gong style). Each test records every operation's start and end time from a shared atomic clock, across thousands of small randomized concurrent runs. Then it searches for *any* ordering consistent with real time that a plain sequential FIFO queue could have produced. If none exists, that history is a bug.

The question I kept asking myself was: how do I know the checker isn't just saying "yes" to everything? So I wrote a deliberately broken queue (secretly a LIFO stack) and fed it in too:

| | histories | wait-free | Michael–Scott | mutex | **broken (control)** |
|---|---|---|---|---|---|
| 4 threads × 5 ops | 5,000 | 0 bad | 0 bad | 0 bad | **4,281 caught** |
| 3 threads × 6 ops | 3,000 | 0 bad | 0 bad | 0 bad | **2,486 caught** |

**A stress test.** Up to 16 threads run 100k random operations each. Then it checks that nothing was lost, nothing was duplicated, and every consumer saw each producer's values in order.

## Results: what the guarantee costs

Intel i7-1165G7 (4 cores / 8 threads), Node.js 24, enqueue–dequeue pairs, median of 5 runs. Sixteen threads means more threads than cores, so the OS is preempting threads in the middle of operations.

<p align="center"><img src="docs/throughput.svg" width="720" alt="throughput: Michael-Scott fastest from 2 threads, wait-free about 6x slower"></p>

| threads | mutex Mops/s | Michael–Scott Mops/s | wait-free Mops/s | p99 latency mutex / MS / WF (µs) |
|---:|---:|---:|---:|---|
| 1 | 19.6 | 13.6 | 2.3 | 0.2 / 0.6 / 2.4 |
| 2 | 7.7 | 12.2 | 2.1 | 1.1 / 0.8 / 3.8 |
| 4 | 4.1 | 8.8 | 1.7 | 6.7 / 1.3 / 7.7 |
| 8 | 3.9 | 8.2 | 1.4 | 29.5 / 3.8 / 14.0 |
| 16 | 2.9 | 6.4 | 1.1 | 91.9 / 5.3 / 14.9 |

The honest headline: **wait-freedom isn't free.** In this textbook form it's about 6× slower than Michael–Scott. That isn't because of contention. It's fixed overhead: every operation scans all *n* phases and all *n* state slots, even when nobody needs help.

There are wins, though:
- **It beats the mutex on tail latency once it's busy.** At 16 threads the mutex queue's p99 is 92 µs, because one preempted lock holder stalls everyone. The wait-free queue's is 15 µs, because nobody ever waits on anybody.
- **The worst case is bounded.** Remember: wait-free bounds *steps*, not wall-clock time. It's a promise about the worst case, not the average, and that's exactly what the first chart shows.

## Low-level bits I had way too much fun with

- **Real threads, real CAS, in JavaScript.** `worker_threads` are genuine OS threads sharing one `SharedArrayBuffer`. `Atomics.compareExchange` compiles down to `LOCK CMPXCHG` on x86. Every "pointer" in this repo is an index into one big `Int32Array`, and `0` means `null`. It's manual memory management in JS.
- **ABA can't happen.** Each thread bump-allocates from its own arena and nothing is freed while the queue lives, so a reference never gets reused. No hazard pointers needed. (The trade-off is that memory grows with the number of operations. That's what the "future" list below is for.)
- **Descriptor recycling.** Every state change builds a fresh descriptor, and under contention many helpers build one for the *same* transition but only one CAS wins. The losers were never published, so nobody else can be holding a reference to them, and it's safe to reuse them. That cut allocations from about 4 to about 2.7 descriptors per operation. It also fixed the benchmark running out of memory at 8 threads.
- **False sharing.** `head`, `tail`, the lock and each thread's `state` slot sit on their own 64-byte cache line, so threads don't fight over cache lines they don't actually share.
- **A futex in JS.** The mutex baseline is Drepper's three-state futex lock from "Futexes Are Tricky": CAS on the fast path, with `Atomics.wait`/`Atomics.notify` to actually put threads to sleep.

## Run it

Requires Node.js 18 or newer and no dependencies.

```bash
npm test          # quick: linearizability + stress (what CI runs)
npm run test:full # the full 8,000-history + 16-thread runs from the report
npm run bench     # throughput + latency -> bench/results.json (takes a few minutes)
npm run report    # rebuilds report/report.pdf and the charts in docs/ from the JSON
```

```
src/queues.js            the three queues (+ the deliberately broken one)
test/linearizability.js  Wing–Gong checker with the negative control
test/stress.js           loss / duplication / FIFO-order checks, worst-case step counter
bench/bench.js           throughput + per-op latency
report/                  paper-style write-up generator and the PDF
```

## What's next

- **Fast-path / slow-path** (Kogan & Petrank 2012): try the cheap Michael–Scott CAS first and only take a ticket after repeated losses. Should recover most of that 6×.
- **Starvation demo:** deliberately slow one thread down and show it stuck in the lock-free queue but still finishing in the wait-free one.
- **Memory reclamation** with hazard pointers, ideally while keeping the whole thing wait-free.
- **C++17 port** to get numbers without the JIT in the way.

## Papers this stands on

- M. Herlihy. *Wait-free synchronization.* TOPLAS 1991.
- M. Michael & M. Scott. *Simple, fast, and practical non-blocking and blocking concurrent queue algorithms.* PODC 1996.
- A. Kogan & E. Petrank. *Wait-free queues with multiple enqueuers and dequeuers.* PPoPP 2011.
- A. Kogan & E. Petrank. *A methodology for creating fast wait-free data structures.* PPoPP 2012.
- S. Timnat & E. Petrank. *A practical wait-free simulation for lock-free data structures.* PPoPP 2014.
- C. Yang & J. Mellor-Crummey. *A wait-free queue as fast as fetch-and-add.* PPoPP 2016.
- J. Wing & C. Gong. *Testing and verifying concurrent objects.* JPDC 1993.

MIT licensed.
