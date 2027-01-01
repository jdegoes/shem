// Ticket 439, unit: the fit counts a column as the wider of its header and its cells (decision 1016's readable
// headers), one rule for the Events table and the Actors list on both hosts. Laws over every shape of heads (bounded:
// a header shorter than, as long as and longer than its cells; unsorted, ascending and descending; a built-in column
// and a state column with its remove button; one that always stays and one that drops; and the mark), each face (the
// terminal's, and the web's at the header and cell `ch`s the platforms draw, or unmeasured) and rooms across the range:
// each column kept is at least as wide as its header, in pixels on the web; what is kept fits the room, or is the
// columns that always stay; a wider room keeps all a narrower one kept; and the note names what went, in the table's
// order. A planted twin that counts the cells alone (the fit before this ticket) keeps a column narrower than its
// header.
import { assert, describe, it } from "vitest"
import { copy } from "../../src/core/copy.ts"
import {
  CARD_BORDER_PX, COLUMN_PAD_PX, fitCard, fitHeads, HEAD_PAD, headCells, headsWithin, headText, type Head, type HeadFace,
  hiddenNote, REMOVE_PX, TERMINAL_HEADS, webHeads
} from "../../src/core/screens.ts"

type Order = Head["order"]
const LABELS = ["WIRE", "LAST ACTIVITY"] as const
/** A header's length against its cells: shorter, as long, longer. */
const VS = [-3, 0, 3] as const
const ORDERS: ReadonlyArray<Order> = ["none", "ascending", "descending"]

const headOf = (i: number, label: string, vs: number, order: Order, state: boolean, drop: number | null): Head => ({
  id: state ? `state:${label}` : `c${i}`, label: state ? label.toLowerCase() : label, sort: null, order,
  path: state ? label.toLowerCase() : null, want: Math.max(1, label.length - vs), drop
})

/** Every column's class, bounded: each label, each length against its cells, each order, built-in or state, kept
 *  always or dropped; and the mark. */
const columns = (): ReadonlyArray<Head> => {
  const out: Array<Head> = [{ id: "mark", label: "MARK", sort: null, order: "none", path: null, want: 2, drop: null }]
  let i = 0
  for (const label of LABELS) for (const vs of VS) for (const order of ORDERS) for (const state of [false, true]) for (const drop of [null, 1])
    if (!(state && drop === null)) out.push(headOf(i++, label, vs, order, state, drop))
  return out
}
/** Tables of those columns, bounded: the mark and one always-stay column, then up to three that drop. */
const tables = (): ReadonlyArray<ReadonlyArray<Head>> => {
  const cols = columns()
  const always = cols.filter((h) => h.drop === null && h.id !== "mark"), drops = cols.filter((h) => h.drop !== null)
  const out: Array<ReadonlyArray<Head>> = []
  for (const a of always) {
    out.push([cols[0]!, a])
    for (let n = 1; n <= 3; n++) for (let at = 0; at + n <= drops.length; at += n)
      out.push([cols[0]!, a, ...drops.slice(at, at + n).map((h, j) => ({ ...h, id: `${h.id}-${j}`, drop: n - j }))])
  }
  return out
}
/** The tables, built once for every law (ticket 546: the laws walk them thousands of times). */
const TABLES = tables()

/** The faces: the terminal's, and the web's at each measure (cells' `ch` 7.5 and 8, a header's 7.56 and 8.2), or
 *  unmeasured. */
const FACES: ReadonlyArray<{ readonly name: string; readonly face: HeadFace; readonly ch: number; readonly head: number }> = [
  { name: "terminal", face: TERMINAL_HEADS, ch: 1, head: 1 },
  ...[[7.5, 7.56], [8, 8.2], [7.5, 8.2], [8, 7.56]].map(([ch, head]) => ({ name: `web ch ${ch} head ${head}`, face: webHeads(head, ch!), ch: ch!, head: head! })),
  { name: "web unmeasured", face: webHeads(undefined, 0), ch: 7.5, head: 7.5 * 1.1 }
]
const ROOMS = Array.from({ length: 50 }, (_, i) => i * 4)

/** A header's width in the face's pixels (the terminal: a cell a pixel): its text, and a state column's remove. */
const headPx = (h: Head, f: typeof FACES[number]) =>
  h.id === "mark" ? 0 : [...headText(h)].length * f.head + (h.path === null ? 0 : f.name === "terminal" ? 0 : REMOVE_PX + f.head)

type Fit = (heads: ReadonlyArray<Head>, room: number, face: HeadFace) => ReadonlyArray<Head>
const fit: Fit = (heads, room, face) => fitHeads(heads, room, HEAD_PAD, face)
/** The fit before this ticket: each column at its cells' width alone. */
const cellsOnly: Fit = (heads, room) => fitHeads(heads, room, HEAD_PAD, { scale: 0, remove: 0 })

/** The first column `f` keeps narrower than its header, else null. */
const narrowerThanItsHead = (f: Fit): string | null => {
  for (const heads of TABLES) for (const face of FACES) for (const room of ROOMS)
    for (const k of f(heads, room, face.face)) {
      const h = heads.find((x) => x.id === k.id)!
      if (k.want * face.ch + 1e-9 < headPx(h, face))
        return `${face.name}: ${headText(h)} kept at ${k.want} cells (${k.want * face.ch}px) for ${headPx(h, face)}px, room ${room}`
    }
  return null
}

describe("a column is as wide as the wider of its header and its cells (ticket 439)", () => {
  it("the generator covers each class: each label, each length against the cells, each order, built-in and state, always and dropped, and the mark", () => {
    const all = tables().flat()
    for (const vs of VS) for (const label of LABELS)
      assert.isTrue(all.some((h) => h.label.toUpperCase() === label && h.want === Math.max(1, label.length - vs)), `${label} ${vs}`)
    for (const o of ORDERS) assert.isTrue(all.some((h) => h.order === o), o)
    assert.isTrue(all.some((h) => h.path !== null) && all.some((h) => h.path === null && h.id !== "mark"))
    assert.isTrue(all.some((h) => h.drop === null && h.id !== "mark") && all.some((h) => h.drop !== null))
    assert.isTrue(tables().every((t) => t.some((h) => h.id === "mark")))
    for (let n = 0; n <= 3; n++) assert.isTrue(tables().some((t) => t.filter((h) => h.drop !== null).length === n), `${n} that drop`)
  })

  it("law: each column kept is at least as wide as its header, on each face, at every room", () => {
    assert.isNull(narrowerThanItsHead(fit))
  })

  it("planted: a twin that counts the cells alone keeps a column narrower than its header", () => {
    const found = narrowerThanItsHead(cellsOnly)
    assert.isNotNull(found)
  })

  it("law: what is kept fits the room, or is the columns that always stay; a wider room keeps all a narrower kept", () => {
    // (ticket 546: the same cases, checked without an assertion per column; one assertion names the first failure)
    const firstFailure = (): string | null => {
      for (const heads of TABLES) for (const face of FACES) {
        let before: ReadonlySet<string> = new Set()
        for (const room of ROOMS) {
          const kept = fit(heads, room, face.face)
          const width = kept.reduce((a, h) => a + h.want + HEAD_PAD, 0)
          if (!(width <= room || kept.every((h) => h.drop === null)))
            return `${face.name} room ${room}: kept ${width} wide, and drops a column that could go`
          const ids = new Set(kept.map((h) => h.id))
          for (const id of before) if (!ids.has(id)) return `${face.name} room ${room}: dropped ${id}, which room ${room - 4} kept`
          before = ids
        }
      }
      return null
    }
    assert.isNull(firstFailure())
  })

  it("law: the note names each column dropped, in the table's order; none when all are kept", () => {
    const firstFailure = (): string | null => {
      for (const heads of TABLES) for (const face of FACES) for (const room of ROOMS) {
        const kept = fit(heads, room, face.face)
        const ids = new Set(kept.map((k) => k.id))
        const gone = heads.filter((h) => !ids.has(h.id))
        const want = gone.length === 0 ? null : copy.list.hiddenColumns(gone.map((h) => h.path ?? h.label.toLowerCase()))
        const note = hiddenNote(heads, kept)
        if (note !== want) return `${face.name} room ${room}: the note is ${JSON.stringify(note)}, not ${JSON.stringify(want)}`
      }
      return null
    }
    assert.isNull(firstFailure())
  })

  it("the header's cells: its text and a sort's arrow at the face's scale, a state column's remove, rounded up; the mark none", () => {
    const wire: Head = { id: "wire", label: "WIRE", sort: null, order: "none", path: null, want: 4, drop: null }
    assert.strictEqual(headCells(wire), 4)
    assert.strictEqual(headCells(wire, webHeads(7.56, 7.5)), 5, "WIRE in the label face, tracked: past 4 cells of 7.5px")
    assert.strictEqual(headText({ ...wire, order: "descending" }), "WIRE ↓")
    assert.strictEqual(headText({ ...wire, order: "ascending" }), "WIRE ↑")
    assert.strictEqual(headCells({ ...wire, id: "mark" }, webHeads(7.56, 7.5)), 0)
    const state: Head = { ...wire, id: "state:a", label: "a", path: "a" }
    assert.strictEqual(headCells(state, webHeads(7.5, 7.5)), Math.ceil(1 + REMOVE_PX / 7.5 + 1))
    assert.strictEqual(headCells(state), 1, "the terminal draws no remove button")
    // (a head that needs no more room is the same head)
    const [same] = headsWithin([{ ...wire, want: 10 }], webHeads(7.56, 7.5))
    assert.strictEqual(same!.want, 10)
  })

  it("fitCard fits a measured card by the web's headers; unmeasured, by the most a header's character takes", () => {
    const heads: ReadonlyArray<Head> = [
      { id: "time", label: "TIME", sort: null, order: "none", path: null, want: 12, drop: null },
      { id: "wire", label: "WIRE", sort: null, order: "none", path: null, want: 4, drop: null }
    ]
    const ch = 7.5, width = 600
    const kept = fitCard(heads, { width, ch, head: 7.56 }, 0)
    assert.deepStrictEqual(kept.map((h) => h.want), [12, 5])
    assert.deepStrictEqual(fitCard(heads, { width, ch }, 0).map((h) => h.want), [12, 5], "unmeasured header: 1.1 a character")
    assert.isAbove(width - CARD_BORDER_PX, kept.reduce((a, h) => a + h.want * ch + COLUMN_PAD_PX, 0))
  })
})
