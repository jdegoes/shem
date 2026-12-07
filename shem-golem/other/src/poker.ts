/** A poker: writes a note to a workspace served by the main component, given
 *  its id in an argument (an id spelled as its sender spelled it: the main
 *  component respells it through the workspace's definition). */
import { Schema } from "effect"
import { Actor, Child, Workspace } from "shem"

export const Poker = Actor.define("poker", {
  methods: { poke: { argument: { target: Actor.idSchema(Workspace.Workspace) }, result: Schema.String } } })
export const poker = Actor.implement(Poker)({
  methods: {
    poke: Child.invocation(Poker.methods.poke, {
      children: { w: Child.one(Workspace.Workspace.methods.write) },
      on: {
        start: ({ state, client }) => [client(state.target).write({ path: "note.md", content: "poked" })],
        done: { w: ({ input, succeed }) => [succeed(input.ok ? "written" : "not written")] }
      }
    })
  }
})
