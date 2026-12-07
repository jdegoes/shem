import { Harness, Model, Workspace } from "shem"
import { serve } from "./shem-cloudflare.js"
import { Layer } from "effect"
import { alarm, counter, desk, job, price, ticker, work } from "./app.js"

/** The harnesses' model: scripted (a streaming function, run in an object). A scribe writes a note through its workspace, then says so. */
const model = Model.scripted((a) => a.system.startsWith("Scribe")
  ? (a.messages.some((m) => m.role === "tool") ? { text: "noted" } : { text: "", calls: [{ id: "n1", name: "write", params: { path: "note.md", content: "from the scribe" } }] })
  : { text: `heard: ${a.messages.length}` })
/** A harness with a workspace: `Workspace.files` keeps the files in the
 *  workspace object's storage (a Worker has no filesystem or shell). */
const scribe = Harness.native({ as: Harness.named("scribe"), contextFiles: [] })
const { ShemActor, worker } = serve({ actors: [counter, desk, alarm, ticker, job, Harness.native({ workspaceTools: false }), scribe, Workspace.files],
  functions: Layer.mergeAll(price, work, model) })
export { ShemActor }
export default worker
