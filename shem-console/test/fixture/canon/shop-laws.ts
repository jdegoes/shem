// The shop seed's laws (ticket 331): what the story says (canon/story.ts), checked over what Shem serves today
// through its inspection routes and the server's log. Each law is a line; `lawsOf` returns the ones that fail.
import type { Dev } from "../shem-dev.ts"
import { orderKey } from "../shem-dev.ts"
import { story } from "./story.ts"

const get = async (dev: Dev, path: string) => {
  const r = await fetch(`${dev.url}${path}`, { headers: dev.headers })
  if (r.status !== 200) throw new Error(`GET ${path}: ${r.status} ${await r.text()}`)
  return r.json() as Promise<any>
}

/** The laws that do not hold over `dev` (empty when the seed told the story). */
export const brokenLaws = async (dev: Dev): Promise<ReadonlyArray<string>> => {
  const seed = dev.shop
  if (seed === undefined) return ["not the shop seed"]
  const broken: Array<string> = []
  const law = (holds: boolean, what: string) => { if (!holds) broken.push(what) }
  law(seed.defectsOnV14.length === story.defectsOnV14, `${story.defectsOnV14} defects on v14 (the seed saw ${seed.defectsOnV14.length})`)
  law(seed.paidOnV14.length === story.paidOnV14, `${story.paidOnV14} paid on v14 (saw ${seed.paidOnV14.length})`)
  law(seed.fixedOnV15.length === story.fixedOnV15, `${story.fixedOnV15} fixed on v15 (saw ${seed.fixedOnV15.length})`)
  law(seed.defectsOnV15.length === story.defectsOnV15, `${story.defectsOnV15} defects again on v15 (saw ${seed.defectsOnV15.length})`)
  law(seed.defectsOnV14.includes(story.example) && seed.fixedOnV15.includes(story.example), `${story.example} is a v14 defect that v15 fixed`)
  law(seed.defectsOnV15.includes(story.stillBroken), `${story.stillBroken} is a defect again on v15`)
  // (what Shem serves: every order listed, readable, and paid exactly when the story says)
  const listed = await get(dev, "/order?limit=1000")
  law(listed.actors.length === seed.orders.length, `every order is live (${listed.actors.length} of ${seed.orders.length})`)
  for (const id of seed.orders) {
    const d = await get(dev, `/order/${encodeURIComponent(orderKey(id))}`)
    law(d.readable === true, `${id} is readable`)
    const paid = !seed.defectsOnV15.includes(id)
    law((d.state.paid !== null) === paid, `${id} is ${paid ? "paid" : "unpaid"}`)
    if (seed.defectsOnV15.includes(id)) law(d.state.total === "", `${id}'s total is ""`)
    if (seed.defectsOnV14.includes(id) && !seed.defectsOnV15.includes(id)) law(typeof d.state.total === "string", `${id}'s total is the string v13 wrote`)
  }
  const payments = await get(dev, "/payment?limit=1000"), shipments = await get(dev, "/shipment?limit=1000"), inventory = await get(dev, "/inventory?limit=10")
  const paid = story.paidOnV14 + story.fixedOnV15
  law(payments.actors.length === paid, `${paid} payments (${payments.actors.length})`)
  law(shipments.actors.length === paid, `${paid} shipments (${shipments.actors.length})`)
  law(inventory.actors.length === 1, "one inventory")
  // (each defect is in the defect log: the server's own lines)
  const defects = (dev.log().match(/order\/arg:\{"id":"o-\d+"\} pay: a defect; its call ends interrupted/g) ?? []).length
  law(defects === story.defectsOnV14 + story.defectsOnV15, `${story.defectsOnV14 + story.defectsOnV15} defects in the server's log (${defects})`)
  law((dev.log().match(/total\.toFixed is not a function/g) ?? []).length === story.defectsOnV14, "v14's defects say total.toFixed is not a function")
  law((dev.log().match(/Cannot convert "" to cents/g) ?? []).length === story.defectsOnV15, `v15's defects say Cannot convert "" to cents`)
  return broken
}
