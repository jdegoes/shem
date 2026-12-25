/**
 * A SQLite file's one connection, on a thread of its own (`sqlite-worker.ts`; ticket 113). The provider asks it what
 * it asked `node:sqlite`'s `DatabaseSync`, with the same answers and failures: `exec`, `prepare` and a statement's
 * `run`, `all`, `get` and `columns`, `isTransaction`, `close`. Those wait for their answer, as `node:sqlite` did, the
 * asker's thread blocked meanwhile (`Atomics.wait` on a shared flag); they are short, because the statements that may
 * sync the file to stable storage, the commits, are asked with `later`, which answers a promise once the statement
 * has run, its sync made: the event loop runs meanwhile. Nothing else may be asked while a `later` is unanswered
 * (`pending`): the connection is then busy, in its thread, and a synchronous ask would block for the sync; it throws
 * instead (a defect of the asker's, never a wait).
 */
import type { SQLInputValue } from "node:sqlite"

const { Worker, MessageChannel, receiveMessageOnPort } = process.getBuiltinModule("node:worker_threads") as typeof import("node:worker_threads")

type Reply = { readonly n?: number; readonly ok: boolean; readonly value?: unknown; readonly error?: { readonly message: string; readonly name: string; readonly code?: unknown; readonly errcode?: unknown; readonly errstr?: unknown }; readonly inTx: boolean }

/** A failure as the connection's thread reported it: an `Error` with SQLite's `code`, `errcode` and `errstr`. */
const rebuilt = (e: NonNullable<Reply["error"]>): Error => {
  const error = new Error(e.message)
  error.name = e.name
  for (const k of ["code", "errcode", "errstr"] as const) if (e[k] !== undefined) (error as unknown as Record<string, unknown>)[k] = e[k]
  return error
}

/** Asked while a commit is in flight on the connection: the asker's defect (it should have waited for it). */
export class Busy extends Error {
  constructor(what: string) { super(`the SQLite connection was asked ${what} while a commit was in flight on it`) }
}

export interface Statement {
  setReadBigInts(on: boolean): void
  setReturnArrays(on: boolean): void
  columns(): ReadonlyArray<unknown>
  run(...args: Array<SQLInputValue>): { readonly changes: number | bigint; readonly lastInsertRowid: number | bigint }
  all(...args: Array<SQLInputValue>): Array<unknown>
  get(...args: Array<SQLInputValue>): unknown
}

export interface Connection {
  exec(sql: string): void
  prepare(sql: string): Statement
  /** Whether a transaction is open on the connection, as its last answer left it. */
  readonly isTransaction: boolean
  /** Whether a statement asked with `later` is still unanswered. */
  readonly pending: boolean
  /** `sql` made on the connection's thread, answered once it has run (a commit: once its sync has returned). */
  later(sql: string): Promise<void>
  /** A statement's `run`, asked as `later` is: a write made outside a transaction commits, and syncs, as it runs. */
  runLater(statement: Statement, ...args: Array<SQLInputValue>): Promise<{ readonly changes: number | bigint; readonly lastInsertRowid: number | bigint }>
  /** A test's hook: each statement asked with `later` waits `before` ms on its thread before it runs, and `after` ms
   *  once it has, so a commit's sync is slow on purpose. Zeros: none. */
  slowCommits(before: number, after: number): void
  /** A test's hook (`test/sqlite-thread.ts` ST1): the handshake's slow moments forced, each in ms: the thread's notify
   *  of an answer late (`lateNotify`), an answer late into its port (`lateReply`), a request late into its port after it
   *  is counted (`lateRequest`). */
  quirks(q: { readonly lateNotify: number; readonly lateReply: number; readonly lateRequest: number }): void
  /** A test's hook: the thread ended under its asker. */
  terminateForTesting(): void
  close(): void
}

/** How long an asker spins for its answer before it waits for it (ms). */
const SPIN = 0.05
const pause = new Int32Array(new SharedArrayBuffer(4))
/** A moment's pause, while a message posted is on its way into its port: a spin, then a sleep of 20 µs, so a thread
 *  preempted midway gets the processor. */
export const relax = (() => { let n = 0; return () => { if (++n % 64 === 0) Atomics.wait(pause, 0, 0, 0.02) } })()
/** The process's own options, for the thread: those that only say what the process's entry is (`--eval`, `--print`
 *  and `--input-type`, which a thread refuses, failing before its code runs) left out; the rest, such as
 *  `--import`'s preloads, kept, so each thread runs as the process does. */
const threadArgv = (): Array<string> => {
  const out: Array<string> = []
  const argv = process.execArgv
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === "-e" || a === "--eval" || a === "-p" || a === "--print" || a === "-pe" || a === "--input-type") { i++; continue }
    if (/^(--eval|--print|--input-type)=/.test(a)) continue
    out.push(a)
  }
  return out
}
/** How long a thread may take to start, which bounds only a thread that will never start (`test/sqlite-thread.ts` ST5
 *  has the derivation). A start waits on the thread's creation, the load of `sqlite-worker.js` and the process's
 *  preloads, and the file's open, which reads its header and takes no lock and makes no sync: 14 ms median, 19 ms at
 *  most, at load 8 on 32 cores; 17 ms and 29 ms at load 18 beside the full suite. 10 s is about 340 times the worst
 *  measured, and under a lease (15 s). */
const START = 10_000
const started = (signal: Int32Array, ended: () => string, worker: { terminate(): unknown }): void => {
  const until = performance.now() + START
  while (Atomics.load(signal, 2) === 0) {
    const left = until - performance.now()
    if (left <= 0) { void worker.terminate(); throw new Error(`the SQLite connection's thread did not start within ${START} ms`) }
    Atomics.wait(signal, 2, 0, left)
  }
  if (Atomics.load(signal, 2) !== 1) throw new Error(`the SQLite connection's thread ended before it started: ${ended()}`)
}
/** `path`'s connection, opened on a thread of its own. */
export const open = (path: string): Connection => {
  // (`signal[0]`: the answer's flag, which the asker waits on; `signal[1]`: the count of requests, which the thread
  // waits on; `signal[2]`: the thread's start, 1 once it has opened the file and can answer, 2 if it ended first)
  const flag = new SharedArrayBuffer(12)
  const signal = new Int32Array(flag)
  // (why the thread ended, if by a failure of its own, as it wrote it)
  const why = new SharedArrayBuffer(4096)
  const ended = () => { const b = new Uint8Array(why); const n = b.indexOf(0); return new TextDecoder().decode(b.slice(0, n < 0 ? b.length : n)) || "no reason given" }
  const requests = new MessageChannel(), sync = new MessageChannel(), later = new MessageChannel()
  const worker = new Worker(new URL("./sqlite-worker.js", import.meta.url), {
    workerData: { path, flag, why, requests: requests.port2, sync: sync.port2, later: later.port2 },
    transferList: [requests.port2, sync.port2, later.port2],
    execArgv: threadArgv()
  })
  // (the thread's start waited for here, once: a thread that fails before its own code runs, as one given the
  // process's `--input-type` did, `test/sqlite-thread.ts` ST5, sets no flag, and its asker would wait for ever)
  started(signal, ended, worker)
  // (the thread keeps no process alive: a statement waits on it synchronously, and a later one holds `later`'s port)
  worker.unref()
  let inTx = false, closed = false
  const waiting = new Map<number, { readonly resolve: (value: unknown) => void; readonly reject: (e: unknown) => void }>()
  let asked = 0
  later.port1.on("message", (r: Reply) => {
    const w = waiting.get(r.n!)
    waiting.delete(r.n!)
    inTx = r.inTx
    if (waiting.size === 0) later.port1.unref()
    if (r.ok) w?.resolve(r.value); else w?.reject(rebuilt(r.error!))
  })
  later.port1.unref()
  // (the thread ended with commits unanswered: each fails, none left waiting)
  worker.on("exit", () => {
    closed = true
    for (const w of waiting.values()) w.reject(new Error(`the SQLite connection's thread ended: ${ended()}`))
    waiting.clear()
    later.port1.unref()
  })
  // (statements the asker no longer holds, finalized on the thread with the next request: one prepared for each
  // statement made unprepared, and those a cache let go, held there for ever otherwise)
  const freed: Array<number> = []
  const registry = new FinalizationRegistry<number>((id) => { freed.push(id) })
  const withFreed = (request: Record<string, unknown>) => freed.length === 0 ? request : { ...request, free: freed.splice(0) }
  let lateRequest = 0
  const quirkPause = (ms: number) => { Atomics.wait(pause, 0, 0, ms) }
  const told = () => { Atomics.add(signal, 1, 1); Atomics.notify(signal, 1) }
  const ask = (request: Record<string, unknown>): unknown => {
    if (closed) throw new Error("the SQLite connection is closed")
    if (waiting.size > 0) throw new Busy(String(request.op))
    Atomics.store(signal, 0, 0)
    if (lateRequest > 0) { told(); quirkPause(lateRequest); requests.port1.postMessage(withFreed(request)) }
    else { requests.port1.postMessage(withFreed(request)); told() }
    // (a short spin first: most statements are answered within it, sparing the thread's wake-up. Then a wait until the
    // flag is raised: a wait can be woken by the thread's notify of the answer before, made late, with the flag still
    // down, and woken so it once read no answer, `test/sqlite-thread.ts` ST1)
    const until = performance.now() + SPIN
    while (Atomics.load(signal, 0) === 0 && performance.now() < until) { /* (spin) */ }
    while (Atomics.load(signal, 0) === 0) Atomics.wait(signal, 0, 0)
    // (the flag raised once the answer is posted: posted, it may still be on its way into the port, by some
    // microseconds, ST1; taken once it is there, unless the thread has ended)
    let got = receiveMessageOnPort(sync.port1)
    while (got === undefined && Atomics.load(signal, 0) === 1) { relax(); got = receiveMessageOnPort(sync.port1) }
    if (got === undefined) { closed = true; throw new Error(`the SQLite connection's thread ended: ${ended()}`) }
    const r = got.message as Reply
    inTx = r.inTx
    if (!r.ok) throw rebuilt(r.error!)
    return r.value
  }
  const askLater = (request: Record<string, unknown>): Promise<any> => {
    if (closed) return Promise.reject(new Error("the SQLite connection is closed"))
    if (waiting.size > 0) return Promise.reject(new Busy(String(request.op)))
    const n = ++asked
    return new Promise((resolve, reject) => {
      waiting.set(n, { resolve, reject })
      later.port1.ref()
      requests.port1.postMessage(withFreed({ ...request, n }))
      told()
    })
  }
  const statement = (sql: string): Statement & { readonly id: number } => {
    const id = ask({ op: "prepare", sql }) as number
    let bigints = false, arrays = false
    const each = (op: "run" | "all" | "get", args: Array<SQLInputValue>) => ask({ op, id, args, bigints, arrays })
    const made: Statement & { readonly id: number } = {
      id,
      setReadBigInts: (on) => { bigints = on },
      setReturnArrays: (on) => { arrays = on },
      columns: () => Array.from({ length: ask({ op: "columns", id }) as number }),
      run: (...args) => each("run", args) as never,
      all: (...args) => each("all", args) as never,
      get: (...args) => each("get", args)
    }
    registry.register(made, id)
    return made
  }
  return {
    exec: (sql) => { ask({ op: "exec", sql }) },
    prepare: statement,
    get isTransaction() { return inTx },
    get pending() { return waiting.size > 0 },
    later: (sql) => askLater({ op: "exec", sql }),
    runLater: (s, ...args) => askLater({ op: "run", id: (s as Statement & { id: number }).id, args, bigints: false, arrays: false }),
    slowCommits: (before, after) => { ask({ op: "slow", before, after }) },
    // (`test/sqlite-thread.ts` ST4: the thread ended under its asker, as a fatal failure of its own would end it)
    terminateForTesting: () => { void worker.terminate() },
    quirks: (q) => { ask({ op: "quirks", lateNotify: q.lateNotify, lateReply: q.lateReply }); lateRequest = q.lateRequest },
    close: () => {
      if (closed) return
      ask({ op: "close" })
      closed = true
      for (const p of [requests.port1, sync.port1, later.port1]) p.close()
      void worker.terminate()
    }
  }
}
