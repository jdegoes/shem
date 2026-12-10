/** A poker: writes a note to a workspace hosted by the main component, given
 *  its id in an argument (an id spelled as its sender spelled it: the main
 *  component respells it through the workspace's definition). */
import { Schema, Exit } from "effect"
import { Actor, Workspace, Call, Method } from "shem"

export const Poker = Actor.define("poker", {
  methods: { poke: { argument: { target: Actor.idSchema(Workspace.Workspace) }, result: Schema.String } } })
export const poker = Actor.implement(Poker)({
  methods: {
    poke: Method.implement(Poker.methods.poke)({
      calls: { w: Call.one(Workspace.Workspace.methods.write) },
      on: {
        start: ({ argument: state, request }) => [request.w({ path: "note.md", content: "poked" }, state.target)],
        response: { w: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? "written" : "not written")] }
      }
    })
  }
})
