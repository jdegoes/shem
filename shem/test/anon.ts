// A request without credentials, by construction, for the inspection gate's checks (decision 496): built with no
// headers, and checked to carry no Authorization header, so a test cannot send one where it means none (a helper with
// a token as its default did, on Golem: shem-golem's scripts/inspection-checks.mjs). `anonRequest` for a handler
// called in process; `getAnon` for a server.
import assert from "node:assert/strict"

/** A `GET` of `url` with no headers at all. */
export const anonRequest = (url: string): Request => {
  const request = new Request(url)
  assert.equal(request.headers.has("authorization"), false, `anonRequest(${url}) carries an Authorization header`)
  return request
}
/** `fetch` of `anonRequest(url)`. */
export const getAnon = (url: string): Promise<Response> => fetch(anonRequest(url))
