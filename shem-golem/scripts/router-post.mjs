// A POST through the router with node:http, for checks that time an answer themselves (attach-past-budget.mjs): no
// timeout but the one given. It settles once, on every way the request can finish (ticket 501):
// - the response's end: its status, body and time taken;
// - the request's error, or no answer within `ms`: status 0, with why;
// - a response cut before its end (its socket closed mid-body: the request's `close`, no `end`): status 0, "the
//   response was cut before its end", with the status and the body that came. Before ticket 501 that case left the
//   promise unsettled; node then exited with the check's await unsettled and the check printed no line.
// scripts/router-post-check.mjs checks each, offline, with the mutant `cut-unsettled` (the post before ticket 501).
import { request } from "node:http"

/** The post for the router at `http` (its origin, no trailing slash): paths are under `/shem`. */
export const routerPost = (http) => (path, body, ms) => new Promise((resolve) => {
  const t = Date.now(), url = new URL(`${http}/shem${path}`), text = body === undefined ? "" : JSON.stringify(body)
  let settled = false, res, got = ""
  const done = (r) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ ...r, ms: Date.now() - t, at: Date.now() }) } }
  const req = request({ hostname: "127.0.0.1", port: url.port, path: url.pathname, method: "POST", headers: { host: url.host, "content-type": "application/json", "content-length": Buffer.byteLength(text) } }, (r) => {
    res = r
    res.setEncoding("utf8")
    res.on("data", (c) => { got += c })
    res.on("end", () => done({ status: res.statusCode, text: got }))
    res.on("error", () => {})
  })
  const timer = setTimeout(() => req.destroy(new Error(`no answer within ${ms} ms`)), ms)
  req.on("error", (e) => done({ status: 0, text: String(e) }))
  // the request's close comes after the response's end, or in its place when the response was cut (or never came)
  req.on("close", () => done({ status: 0, text: res === undefined ? "the request closed with no answer" : `the response was cut before its end (status ${res.statusCode}, after ${got.length} characters): ${got.slice(0, 300)}` }))
  req.end(text)
})
