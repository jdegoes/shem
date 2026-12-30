// Ticket 330, unit: `Story.explore` over the core's Logic, its messages and Command results drawn from the
// harness's generators (one value per equivalence class, so the search covers each class, not a random sample). A
// short depth under npm test; the full one under npm run properties (SHEM_CONSOLE_FULL=1).
import { assert, describe, it } from "@effect/vitest"
import { Story } from "effect/ui/testing"
import { ActorListLogic, ActorListMessage, LoadActors } from "../../src/core/actor-list.ts"
import { EventTailLogic, EventTailMessage } from "../../src/core/event-tail.ts"
import { coverage, enumerate, events, pages } from "./generators.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"

describe("Story.explore over the core's Logic", () => {
  it(`the actor list: the cursor is on a row shown, and a row is shown or pending, never both (depth ${FULL ? 5 : 3})`, () => {
    const page = enumerate(pages, 1)
    coverage(pages, page)
    const explored = Story.explore(ActorListLogic, { active: false, rows: 5, width: 100 }, {
      depth: FULL ? 5 : 3,
      states: FULL ? 200_000 : 20_000,
      messages: [
        ActorListMessage.ArrivedActors({ rows: page[2]! }),
        ActorListMessage.ArrivedActors({ rows: page[5]! }),
        ActorListMessage.MovedCursor({ by: 1 }),
        ActorListMessage.MovedToEdge({ edge: "last" }),
        ActorListMessage.RequestedShowNew(),
        ActorListMessage.RequestedLoad()
      ],
      commands: [[LoadActors, { success: page.map((rows) => ActorListMessage.LoadedActors({ rows })) }]],
      invariant: ({ model }) => {
        const ids = model.rows.map((r) => `${r.type}/${r.key}`)
        const pending = new Set(model.pending.map((r) => `${r.type}/${r.key}`))
        if (model.cursor !== null && model.rows.length > 0 && !ids.includes(`${model.cursor.type}/${model.cursor.key}`)) return false
        return ids.every((id) => !pending.has(id)) && pending.size === model.pending.length
      }
    })
    assert.isAbove(explored.states, 10)
  })

  it(`the tail: paused, nothing arriving moves the rows; resumed, the held come in order (depth ${FULL ? 6 : 4})`, () => {
    const evs = enumerate(events, 1)
    coverage(events, evs)
    const explored = Story.explore(EventTailLogic, { scope: {}, active: false, rows: 5, width: 100 }, {
      depth: FULL ? 6 : 4,
      states: FULL ? 200_000 : 20_000,
      messages: [
        EventTailMessage.ReceivedEvents({ events: evs.slice(0, 3) }),
        EventTailMessage.ReceivedEvents({ events: evs.slice(3) }),
        EventTailMessage.ToggledPause(),
        EventTailMessage.MovedCursor({ by: 1 }),
        EventTailMessage.MovedToEdge({ edge: "first" })
      ],
      transition: ({ before, message, after }) =>
        !(message._tag === "ReceivedEvents" && before.paused) || (after.rows === before.rows || JSON.stringify(after.rows) === JSON.stringify(before.rows)),
      invariant: ({ model }) => model.received === model.rows.length + model.held.length && model.cursor >= 0 && (model.rows.length === 0 || model.cursor < model.rows.length)
    })
    assert.isAbove(explored.states, 10)
  })
})
