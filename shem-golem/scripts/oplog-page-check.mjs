// Golem's oplog pages, read as the provider reads them (src/oplog-page.ts), and how a writer lets an inbox go, checked
// statically:
// 1. `bodied` gives every entry a body: an entry over 1 MiB, which Golem's page omits (`OmittedOplogEntry`:
//    `{ oplogIndex, entryType, timestamp, size }`, no `entry`), keeps its type, marked `omitted`; Golem's route for one
//    entry alone answers 404 (G40), so its body is not read. Ticket 32's first server run: a reader read `e.entry.type`
//    on one and threw, failing its agent for good.
// 2. In src/shem-golem.ts every read of an oplog page goes through `oplogPage`, which returns `bodied` entries, and a
//    page Golem cut short at its 8 MiB response budget is read on to the last index asked for (`pageRest`).
// 3. An agent not there reads as gone whether Golem answers 404 or, for a deleted agent's oplog, 400 "does not exist"
//    (`agentGone`, G44, ticket 94).
// 4. A writer lets an inbox go in one of three ways only: with the `gone` its watch on the reader found
//    (`releaseWhenRead`, an actor's `~watch`), as a record's (`letGoRecord`), or for a reply-to that names no reader
//    (`letGoReaderless`); never bare (ticket 32's gap 5: a bare `letGo` left a call's inbox for good once its reader
//    ended before its close, where `deleteHelpers` is on).
// 5. No closing trigger is swallowed: each fails its invocation or is caught by `closingFailed` (logged, and counted in
//    the log "closing-failed" when traced). Mutant `closing-swallowed`.
// Mutants: `omitted-entry-thrown`, `omitted-branch-dropped`, `page-next-ignored` (pure); `history-raw-items`, `page-unbodied`,
// `page-rest-unread`, `raw-page-read`, `gone-404-only`, `refused-bare-letgo`, `letgo-not-gone`,
// `readerless-with-reader`, `record-letgo-elsewhere`, `closing-swallowed` (in src/shem-golem.ts).
//   node scripts/oplog-page-check.mjs [--mutants]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src")
const target = 'ShemInbox("wf-1")'
const named = (i, type, extra = {}) => ({ oplogIndex: i, entry: { type, ...extra } })
// (Golem 1.6.4's page items are a tagged union: `Omitted`, an entry over `max_inline_oplog_entry_size` (1 MiB), has no
// `entry`, only its type, time and size; the investigation of 2026-12-17)
const omitted = (i, entryType) => ({ type: "Omitted", oplogIndex: i, entryType, timestamp: "2026-12-17T01:20:32Z", size: 1572864, componentRevision: 1 })
/** What the pure reader must say; each a failure's text, none when it holds. */
const pureFailures = async (file) => {
  const lw = await import(file)
  const out = []
  const run = (label, f) => { try { const why = f(); if (why) out.push(`${label}: ${why}`) } catch (e) { out.push(`${label}: threw ${String(e)}`) } }
  // a page as Golem serves it: a Start naming the helper (2), its End (3), an omitted Start (5), an omitted End (6)
  const page = [named(1, "Create"), named(2, "Start", { request: target }), named(3, "End", { startIndex: 2 }), omitted(5, "Start"), omitted(6, "End")]
  run("bodied", () => {
    const b = lw.bodied(page)
    return b.every((e) => typeof e.entry === "object" && e.entry !== null) && b[3].entry.type === "Start" && b[3].entry.omitted === true ? "" : `bodies ${JSON.stringify(b)}`
  })
  // a page Golem cut short at its 8 MiB budget: twelve entries of 900 KiB asked for, eight served; the rest is read
  run("page-cut-short-read-on", () => {
    const served = Array.from({ length: 8 }, (_, k) => named(k + 1, "End", { startIndex: 0 }))
    const rest = lw.pageRest(1, 12, served), whole = lw.pageRest(1, 12, Array.from({ length: 12 }, (_, k) => named(k + 1, "Log"))), empty = lw.pageRest(9, 4, [])
    return rest?.from === 9 && rest?.count === 4 && whole === undefined && empty === undefined ? "" : `rest ${JSON.stringify(rest)}, whole ${JSON.stringify(whole)}, empty ${JSON.stringify(empty)}`
  })
  return out
}
/** Where src/shem-golem.ts reads an oplog page without `bodied`. */
const unbodiedReads = (text) => {
  const out = []
  const lines = text.split("\n")
  // (or the inspection routes' history read, `actorOplog`, main's ticket 69: each item through the core's
  // `oplogDocumentOfRest`, which keeps an omitted entry as `Omitted` with its type, and read on page after page to an
  // empty one, so a page Golem cut short is read on too; within the four lines after its fetch)
  const throughDocument = (i) => lines.slice(i, i + 6).some((x) => x.includes("oplogDocumentOfRest(")) && lines.slice(i, i + 12).some((x) => /if \(got\.length === 0\) return docs/.test(x))
  lines.forEach((l, i) => { if (l.includes("/oplog?") && !l.includes("bodied(") && !/golemRest\(api, `\$\{base\}\/oplog\?/.test(l) && !throughDocument(i)) out.push(`line ${i + 1}: ${l.trim().slice(0, 120)}`) })
  const page = text.slice(text.indexOf("const oplogPage = "), text.indexOf("/** Entries that are not history"))
  if (!/entries: bodied\(got\)/.test(page)) out.push("oplogPage returns its page without bodied")
  if (!/for \(let rest = pageRest\(from, count, got\); rest !== undefined; rest = pageRest\(from, count, got\)\)/.test(page)) out.push("oplogPage does not read on a page Golem cut short (pageRest)")
  // (3: an agent not there, as Golem answers it for a deleted agent's oplog, G44)
  // (the reading itself is src/oplog-page.ts's agentGone, pinned to Golem's real body by scripts/agent-gone.mjs)
  if (!text.includes('const agentGone = (r: { readonly status: number; readonly text: string }) => isAgentGone(r.status, r.text)')) out.push("agentGone is not oplog-page.ts's (G44): an agent not there is read some other way")
  if (!page.includes("return { status: agentGone(r) ? 404 : r.status,")) out.push("oplogPage does not read an agent not there as 404 (agentGone)")
  // (7: a writer lets an inbox go only with the `gone` its watch on the reader found, or as a record's (`letGoRecord`),
  // or for a reply-to that names no reader (`letGoReaderless`), never bare: a bare `letGo` left a call's inbox for good
  // once its reader ended before its close, gap 5's router-first-call-stall. Across the whole file)
  lines.forEach((l, i) => {
    if (/^\s*(\/\/|\*|\/\*\*)/.test(l)) return
    if (l.includes("letGo.trigger(") && !l.includes("c.letGo.trigger({ holder: JSON.stringify(h), gone })")) out.push(`line ${i + 1}: a letGo sent outside letGoInbox: ${l.trim().slice(0, 120)}`)
    for (const m of l.matchAll(/(?<![\w.])letGoInbox\(([^()]*(?:\([^()]*\))?[^()]*)\)/g)) {
      const args = m[1].split(",").map((x) => x.trim())
      if (/const letGoInbox = /.test(l) || /const letGo(Record|Readerless) = /.test(l)) continue
      if (args.length < 3 || args[2] === "false") out.push(`line ${i + 1}: an inbox let go with no gone its watch found: ${l.trim().slice(0, 120)}`)
    }
    for (const m of l.matchAll(/letGoRecord\(/g)) if (!/const letGoRecord = /.test(l) && !(l.includes("recordOf(") || /of due\) yield\* letGoRecord\(/.test(l))) out.push(`line ${i + 1}: a letGoRecord not for a record: ${l.trim().slice(0, 120)}`)
    for (const m of l.matchAll(/letGoReaderless\(/g)) {
      if (/const letGoReaderless = /.test(l)) continue
      const before = l.slice(0, m.index)
      if (!(/reader === undefined \? $/.test(before) || (/if \(single\.reader === undefined\) return yield\* $/.test(before)) || (/reader !== undefined \? releaseWhenRead\([^)]*\) : $/.test(before))))
        out.push(`line ${i + 1}: a letGoReaderless where a reader may be named: ${l.trim().slice(0, 120)}`)
    }
  })
  // (5: no closing trigger swallowed: a trigger toward a helper's closing gate (`close`, `letGo`, `leave`, `release`,
  // `unsent`, `expire`, `finish`) either fails its invocation (Golem runs it again) or is caught by `closingFailed`,
  // which logs it and, traced, counts it in the log "closing-failed"; never `Effect.ignore`d, nor caught otherwise)
  const tl = text.split("\n")
  tl.forEach((l, i) => {
    if (/^\s*(\/\/|\*)/.test(l) || !/\.(close|letGo|leave|release|unsent|expire|finish)\.trigger\(/.test(l)) return
    const around = tl.slice(Math.max(0, i - 1), i + 3).join("\n")
    if (/Effect\.ignore/.test(around)) out.push(`line ${i + 1}: a closing trigger swallowed (Effect.ignore): ${l.trim().slice(0, 120)}`)
    else if (/catchCause|catchAll|orElse/.test(around) && !/closingFailed\(/.test(around)) out.push(`line ${i + 1}: a closing trigger's failure caught other than by closingFailed: ${l.trim().slice(0, 120)}`)
  })
  return out
}

let failed = false
const report = (label, failures) => {
  if (failures.length === 0) console.log(`ok - ${label}`)
  else { failed = true; console.log(`not ok - ${label}: ${failures.slice(0, 3).join("; ")}`) }
}
const lwSource = readFileSync(join(src, "oplog-page.ts"), "utf8"), sgSource = readFileSync(join(src, "shem-golem.ts"), "utf8")
report("oplog-page-omitted: an omitted entry keeps its type, and a page cut short is read on", await pureFailures(join(src, "oplog-page.ts")))
report("oplog-pages-bodied: every oplog page read goes through bodied, an agent not there reads as gone, and no inbox is let go bare", unbodiedReads(sgSource))
if (process.argv.includes("--mutants")) {
  const dir = mkdtempSync(join(tmpdir(), "oplog-page-check-"))
  try {
    const pure = {
      "omitted-entry-thrown": (s) => s.replace("e.entry !== undefined && e.entry !== null ? e as BodiedEntry", "true ? e as BodiedEntry"),
      "omitted-branch-dropped": (s) => s.replace("export const bodied = (entries: ReadonlyArray<PageEntry>): ReadonlyArray<BodiedEntry> =>\n  entries.map(", "export const bodied = (entries: ReadonlyArray<PageEntry>): ReadonlyArray<BodiedEntry> =>\n  entries.filter((e) => e.entry !== undefined).map("),
      "page-next-ignored": (s) => s.replace("return last < end ? { from: last + 1, count: end - last } : undefined", "return undefined")
    }
    let n = 0
    for (const [name, f] of Object.entries(pure)) {
      const mutated = f(lwSource)
      if (mutated === lwSource) { failed = true; console.log(`not ok - oplog-page mutant ${name}: it does not apply (the source changed)`); continue }
      const file = join(dir, `oplog-page-${n++}.ts`)
      writeFileSync(file, mutated)
      const caught = await pureFailures(file)
      if (caught.length > 0) console.log(`ok - oplog-page mutant ${name} caught: ${caught[0].slice(0, 160)}`)
      else { failed = true; console.log(`not ok - oplog-page mutant ${name}: not caught`) }
    }
    const reads = {
      "page-unbodied": (s) => s.replace("entries: bodied(got) as ReadonlyArray<OplogEntry>", "entries: got as ReadonlyArray<OplogEntry>"),
      "page-rest-unread": (s) => s.replace("for (let rest = pageRest(from, count, got); rest !== undefined; rest = pageRest(from, count, got))", "for (let rest = undefined as ReturnType<typeof pageRest>; rest !== undefined;)"),
      "refused-bare-letgo": (s) => s.replace("yield* (reader !== undefined ? releaseWhenRead(helper.inbox, fenceAt, reader, false) : letGoReaderless(helper.inbox, fenceAt))", "yield* owned(agentIdText(helper.inbox, fenceAt), Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: fenceAt }), (c: any) => c.letGo.trigger({ holder: me, gone: false }))))"),
      "letgo-not-gone": (s) => s.replace("yield* letGoInbox(single.inboxType, single.inbox, !l.closed)", "yield* letGoInbox(single.inboxType, single.inbox, false)"),
      "readerless-with-reader": (s) => s.replace(": single.reader === undefined ? letGoReaderless(single.inboxType, single.inbox) : releaseWhenRead(single.inboxType, single.inbox, single.reader, readerGoneSeen))", ": letGoReaderless(single.inboxType, single.inbox))"),
      "record-letgo-elsewhere": (s) => s.replace("          return yield* letGoInbox(single.inboxType, single.inbox, true)\n", "          return yield* letGoRecord(single.inboxType, single.inbox)\n"),
    }
    reads["closing-swallowed"] = (s) => s.replace('.pipe(Effect.catchCause((cause) => closingFailed(agentIdText(helper.inbox, kept), "unsent", cause)))', ".pipe(Effect.ignore)")
    reads["gone-404-only"] = (s) => s.replace("=> isAgentGone(r.status, r.text)", "=> r.status === 404")
    // (the history read's items taken raw, not through oplogDocumentOfRest: no longer exempt)
    reads["history-raw-items"] = (s) => s.replace("const got = items.flatMap((x) => { const d = oplogDocumentOfRest(x); return d === undefined ? [] : [d] })", "const got = items as Array<OplogDocument>")
    // (the one paged read left since decision 591 removed the input agent's `closeMayCome`: a worker's of its own oplog)
    reads["raw-page-read"] = (s) => s.replace("const r = yield* oplogPage(api, `${process.env.GOLEM_COMPONENT_ID}/workers/${encodeURIComponent(me)}`, 1, OPLOG_PAGE)", "const r = yield* golemRest(api, `${process.env.GOLEM_COMPONENT_ID}/workers/${encodeURIComponent(me)}/oplog?count=${OPLOG_PAGE}&from=1`)")
    for (const [name, f] of Object.entries(reads)) {
      const mutated = f(sgSource)
      if (mutated === sgSource) { failed = true; console.log(`not ok - oplog-page mutant ${name}: it does not apply (the source changed)`); continue }
      const caught = unbodiedReads(mutated)
      if (caught.length > 0) console.log(`ok - oplog-page mutant ${name} caught: ${caught[0]}`)
      else { failed = true; console.log(`not ok - oplog-page mutant ${name}: not caught`) }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
process.exit(failed ? 1 : 0)
