/** The actors the main component hosts: `main.ts` hosts them and
 *  `npm run cards` derives their permission cards from the same list. */
import { Harness, Workspace } from "shem"
import { caller as dplCaller, counter as dplCounter, holder as dplHolder } from "./deploys-app.js"
import { DEPLOYS_VERSION } from "./deploys-version.js"
import { apiUser, echoer, pacer, regionAsk, hbtap, hbtally, hbnote, hangs, hrcounter, later, keyer, marker, slow, turnOnce, whom, gate, alarm, alarmrun, caller83, counter, selfy, spin, target83, voidarg, xorder, desk, front, meter, pairtwo, pcrash, pmaker, ptrio, pworker, racer, shouter, ticker } from "./app.js"

export const harness = Harness.loop({ workspaceTools: false })
/** A harness with a workspace: `Workspace.files` keeps the files in the
 *  workspace actor's state (no shell runs in a Golem component). */
export const Scribe = Harness.named("scribe")
export const scribe = Harness.loop({ as: Scribe, contextFiles: [] })
/** Ticket 13's actors, in the version deployed (scripts/deploys.mjs). */
export const deploysActors = [dplCounter(DEPLOYS_VERSION), dplHolder, dplCaller(DEPLOYS_VERSION === "v1" ? 1 : 2)] as const
export const mainActors = [counter, desk, front, alarm, ticker, meter, shouter, harness, scribe, Workspace.files, racer, pairtwo, pworker, pmaker, pcrash, ptrio, alarmrun, xorder, selfy, spin, voidarg, target83, caller83, gate, keyer, hangs, slow, echoer, whom, later, hrcounter, apiUser, marker, pacer, turnOnce, hbtap, hbtally, hbnote, regionAsk, ...deploysActors] as const
