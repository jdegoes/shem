// Ticket 441, unit: the columns a web table keeps are fitted to its card as the browser measured it (its content
// width and the cells' `ch`), not to an assumed 8px a cell. Laws over every shape of heads (bounded: one or two
// columns that always stay, none to three that drop, each want short, middling or the cap), each face's `ch` the
// platforms draw (7.5px on macOS, 8px on Linux, and others round them) and card widths across the range: what it keeps
// beyond the columns that always stay spans at most the card; a wider card keeps all a narrower one kept; unmeasured,
// the host's estimate stands. A planted twin that counts 8px cells breaks the first law at a `ch` of 8.4px.
import { assert, describe, it } from "vitest"
import { ActorListMessage, actorListInit, measured, reduce } from "../../src/core/actor-list.ts"
import { EventsMessage, eventsInit, reduce as reduceEvents } from "../../src/core/events.ts"
import { CARD_BORDER_PX, COLUMN_PAD_PX, fitCard, fitHeads, HEAD_PAD, type Head, webHeads } from "../../src/core/screens.ts"

const head = (id: string, want: number, drop: number | null): Head =>
  ({ id, label: id.toUpperCase(), sort: null, order: "none", path: null, want, drop })
const WANTS = [1, 6, 24]
/** Every shape of heads, bounded: 1 or 2 always-stay columns, 0 to 3 that drop, each want from WANTS. */
const shapes = (): ReadonlyArray<ReadonlyArray<Head>> => {
  const out: Array<ReadonlyArray<Head>> = []
  const wantsOf = (n: number): Array<Array<number>> => n === 0 ? [[]] : wantsOf(n - 1).flatMap((ws) => WANTS.map((w) => [...ws, w]))
  for (let always = 1; always <= 2; always++)
    for (let drops = 0; drops <= 3; drops++)
      for (const ws of wantsOf(always + drops))
        out.push(ws.map((w, i) => i < always ? head(`a${i}`, w, null) : head(`d${i}`, w, drops - (i - always))))
  return out
}
const CHS = [7, 7.2, 7.5, 8, 8.4, 9.6]
const WIDTHS = Array.from({ length: 70 }, (_, i) => i * 13)
const px = (hs: ReadonlyArray<Head>, ch: number) => hs.reduce((a, h) => a + h.want * ch + COLUMN_PAD_PX, 0)
const ids = (hs: ReadonlyArray<Head>) => hs.map((h) => h.id)
type Fit = (heads: ReadonlyArray<Head>, card: { readonly width: number; readonly ch: number }) => ReadonlyArray<Head>

/** The first case where `fit` keeps more than the always-stay columns and they span past the card, else null. */
const pastTheCard = (fit: Fit): string | null => {
  for (const heads of shapes()) {
    const always = heads.filter((h) => h.drop === null)
    for (const ch of CHS) for (const width of WIDTHS) {
      const kept = fit(heads, { width, ch })
      if (kept.length > always.length && px(kept, ch) > width - CARD_BORDER_PX + 1e-6)
        return `${ids(heads).join(",")} wants ${heads.map((h) => h.want).join(",")} at ${width}px, ch ${ch}: ${px(kept, ch)}px`
    }
  }
  return null
}

describe("the columns that fit a measured card (ticket 441)", () => {
  it("the generator covers each class: 1 and 2 always-stay columns, 0 to 3 that drop, each want", () => {
    const all = shapes()
    for (let a = 1; a <= 2; a++) for (let d = 0; d <= 3; d++)
      assert.isTrue(all.some((hs) => hs.filter((h) => h.drop === null).length === a && hs.filter((h) => h.drop !== null).length === d), `${a} and ${d}`)
    for (const w of WANTS) assert.isTrue(all.some((hs) => hs.some((h) => h.drop !== null && h.want === w)), `a dropping want of ${w}`)
  })

  it("law: what it keeps beyond the columns that always stay spans at most the card, at every ch", () => {
    assert.isNull(pastTheCard((heads, card) => fitCard(heads, card, 0)))
  })

  it("planted: a twin that counts 8px cells runs past the card at a ch of 8.4px", () => {
    const assumed: Fit = (heads, card) => fitHeads(heads, (card.width - CARD_BORDER_PX) / 8, COLUMN_PAD_PX / 8)
    const found = pastTheCard(assumed)
    assert.isNotNull(found)
    assert.match(found!, /ch (8\.4|9\.6)/)
  })

  it("law: a wider card keeps every column a narrower one kept", () => {
    for (const heads of shapes()) for (const ch of CHS) {
      let before: ReadonlyArray<string> = []
      for (const width of WIDTHS) {
        const kept = ids(fitCard(heads, { width, ch }, 0))
        for (const id of before) assert.include(kept, id, `${ids(heads).join(",")} at ${width}px, ch ${ch}`)
        before = kept
      }
    }
  })

  it("unmeasured (no card, a width or a ch of 0), the host's estimate stands", () => {
    for (const heads of shapes().slice(0, 40)) for (const room of [0, 20, 60, 200]) {
      const est = ids(fitHeads(heads, room, HEAD_PAD, webHeads(undefined, 0)))
      for (const card of [undefined, null, {}, { width: 0, ch: 8 }, { width: 400 }, { ch: 8 }, { width: 400, ch: 0 }])
        assert.deepStrictEqual(ids(fitCard(heads, card, room)), est, JSON.stringify(card))
    }
  })

  it("measured: a new width or ch replaces the last; a 0 (a hidden card) keeps it", () => {
    assert.deepStrictEqual(measured(undefined, { width: 451 }), { width: 451 })
    assert.deepStrictEqual(measured({ width: 451 }, { ch: 7.5 }), { width: 451, ch: 7.5 })
    assert.deepStrictEqual(measured({ width: 451, ch: 7.5 }, { width: 0 }), { width: 451, ch: 7.5 })
    assert.deepStrictEqual(measured({ width: 451, ch: 7.5 }, { width: 600, ch: 8 }), { width: 600, ch: 8 })
  })

  it("MeasuredCard sets the list's card and leaves its last word; the Events screen's the same", () => {
    const list = reduce({ ...actorListInit(), note: "a word" }, ActorListMessage.MeasuredCard({ width: 451, ch: 8 }))
    assert.deepStrictEqual(list.card, { width: 451, ch: 8 })
    assert.strictEqual(list.note, "a word")
    const events = reduceEvents(eventsInit(), EventsMessage.MeasuredCard({ ch: 7.5 }))
    assert.deepStrictEqual(events.card, { ch: 7.5 })
  })
})
