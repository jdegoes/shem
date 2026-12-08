import { Layer } from "effect"
import { Model } from "shem"
import { budget, serve } from "./shem-golem.js"
import { charge, gateCheck, gateShow, price, upper } from "./app.js"
import { mainActors } from "./actors.js"

/** The harnesses' model: scripted (a streaming function, run in worker
 *  agents). A scribe writes a note through its workspace, then says so. */
const model = Model.scripted((a) => a.system.startsWith("Scribe")
  ? (a.messages.some((m) => m.role === "tool") ? { text: "noted" } : { text: "", calls: [{ id: "n1", name: "write", params: { path: "note.md", content: "from the scribe" } }] })
  : { text: `heard: ${a.messages.length}` })

// http: Http.handler's routes at /shem, so Effect code elsewhere reaches these actors with Http.provider
serve({ actors: mainActors, functions: Layer.mergeAll(price, charge.pipe(Layer.provide(budget)), model, upper, gateCheck, gateShow), http: "/shem" })
