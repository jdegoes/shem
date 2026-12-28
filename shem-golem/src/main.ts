import { Effect, Layer, Ref } from "effect"
import { Http, Model } from "shem"
import { budget, cleanupFromEnv, host } from "./shem-golem.js"
import { ibFeed, ibSlow, steadyOps, bigCaller, bigEmit, charge, clientApi, fnAwaitHang, fnFlood, fnFloodRead, fnHang, hbGen, hbReader, paced, pacedIn, gateCheck, gateShow, hrTotal, keyOf, plan, price, slowReader, releasePromise, replayCheck, fnLatch, fnLatchIn, fnOwner, fnWaiter, stamp, TriggerLog, upper, whoAmI, whoHears, inSink, fnTick, fnRegion, fnRegions, inTimer, fnSleep, cancelTimerFn, upperWho, endParity, fnFreeze, fnVia } from "./app.js"
import { mainActors } from "./actors.js"
import { keyedNext, pair as samePair } from "./same-key-app.js"
import { f1 as dplF1, f2 as dplF2 } from "./deploys-app.js"
import { DEPLOYS_VERSION } from "./deploys-version.js"
import { umvcost, umvfn } from "./unmovable-app.js"
import "./deploy-probe.js" // deploy-check's measure of Golem's agent creation (scripts/deploy-check.mjs)
import "./deploy-twin.js" // deploy-check's measure of the lag beside its requests, creating nothing (scripts/deploy-check.mjs)
import "./rpc-redo-probe.js" // the RPC redo probe of a deletion (scripts/rpc-redo.mjs)
import "./stall-probe.js" // G34's probe, no Shem code (scripts/stall-repro.mjs)
import "./stream-probe.js" // G39's probe, no Shem code (scripts/rest-stream-durable.mjs)
import "./complete-probe.js" // ticket 138's probe, no Shem code (scripts/complete-trap.mjs)
import "./spin-probe.js" // ticket 139's probes, no Shem code (scripts/spin-starve.mjs)
import { OTick } from "../other/src/otick.js"
import { Poker } from "../other/src/poker.js"
import { Relay } from "../other/src/relay.js"
import { Region } from "../other/src/region.js"

/** The harnesses' model: scripted (a streaming function, run in worker
 *  agents). A scribe writes a note through its workspace, then says so. */
const model = Model.scripted((a) => a.system.startsWith("Scribe")
  ? (a.messages.some((m) => m.role === "tool") ? { text: "noted" } : { text: "", calls: [{ id: "n1", name: "write", params: { path: "note.md", content: "from the scribe" } }] })
  : { text: `heard: ${a.messages.length}` })

// http: Http.handler's routes at /shem, so Effect code elsewhere reaches these actors with Http.provider;
// cleanup: Golem's REST API from the environment (golem.yaml), so each call's helper agents are deleted;
// remote: the other component's actor types, which the router serves too (as Http.handler serves those it is given);
// inspection: the inspection routes (GET /<actor>, ticket 65) behind a bearer token (scripts/actors.mjs)
host({
  actors: mainActors,
  functions: Layer.mergeAll(ibFeed, ibSlow, keyedNext, samePair, price, charge.pipe(Layer.provide(budget)), model, upper, gateCheck, gateShow, keyOf, whoAmI, whoHears, inSink, steadyOps, plan, hrTotal, clientApi, bigEmit, bigCaller, fnHang, fnAwaitHang, fnFlood, fnFloodRead, stamp, paced, pacedIn, hbReader, hbGen, slowReader, releasePromise, replayCheck, fnLatch, fnLatchIn, fnOwner, fnWaiter, umvfn, umvcost, DEPLOYS_VERSION === "v1" ? dplF1 : dplF2, fnTick, fnRegion, fnRegions, inTimer, fnSleep, cancelTimerFn, upperWho, endParity, fnFreeze, fnVia),
  http: "/shem", cleanup: cleanupFromEnv, deleteHelpers: false, remote: [Relay, Poker, OTick, Region],
  inspection: Http.bearer({ token: "shem-inspect-test" })
})

// ticket 14's test: what each run of the triggered function reported
TriggerLog.implement({
  init: () => Ref.make<ReadonlyArray<string>>([]),
  methods: (log: Ref.Ref<ReadonlyArray<string>>) => ({
    add: ({ entry }: { entry: string }) => Ref.update(log, (es) => [...es, entry]),
    list: () => Effect.map(Ref.get(log), (es) => JSON.stringify(es.map((e) => JSON.parse(e))))
  })
} as never)
