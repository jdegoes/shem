// Ticket 332, unit: the web walks' per-step assertions (test/system/web/walk-judge.ts) judge recorded page states:
// a page error, a dead control, a dialog parameter left in the URL, a history entry added by Esc or `-`, and a write
// from a single-letter key each fail a step; a clean step passes.
import { assert, describe, it } from "@effect/vitest"
import { isLeavingError, judge, type PageState } from "../system/web/walk-judge.ts"

const at = (over: Partial<PageState> = {}): PageState =>
  ({ url: "http://127.0.0.1:7000/actors/cart/k", history: 2, errors: [], dead: [], dialogOpen: false, writes: [], ...over })

describe("the walk's per-step assertions", () => {
  it("a clean step passes", () => {
    assert.deepStrictEqual(judge("j", at(), at()), [])
    assert.deepStrictEqual(judge("Enter", at(), at({ history: 3 })), [], "Enter may open a screen with an entry")
  })

  it("a page error fails the step that raised it, and only that one", () => {
    assert.match(judge("x", at(), at({ errors: ["boom"] })).join(), /a page error: boom/)
    assert.deepStrictEqual(judge("j", at({ errors: ["boom"] }), at({ errors: ["boom"] })), [])
  })

  it("a dead control fails", () => {
    assert.match(judge("2", at(), at({ dead: ['button "Retry"'] })).join(), /dead controls: button "Retry"/)
  })

  it("a dialog parameter left in the URL fails once no dialog is open, not while one is", () => {
    assert.match(judge("Escape", at(), at({ url: "http://127.0.0.1:7000/actors?dialog=retry" })).join(), /keeps dialog/)
    assert.deepStrictEqual(judge("r", at(), at({ url: "http://127.0.0.1:7000/actors?dialog=retry", dialogOpen: true })), [])
    assert.deepStrictEqual(judge("j", at(), at({ url: "http://127.0.0.1:7000/actors?q=defect" })), [], "a view's own parameter stays")
  })

  it("Esc and - adding a history entry fail; other keys may", () => {
    assert.match(judge("Escape", at({ history: 3 }), at({ history: 4 })).join(), /added a history entry/)
    assert.match(judge("-", at({ history: 3 }), at({ history: 4 })).join(), /added a history entry/)
    assert.deepStrictEqual(judge("Escape", at({ history: 4 }), at({ history: 4 })), [])
  })

  it("a single-letter key that writes on its own fails; Enter in a dialog may write", () => {
    assert.match(judge("d", at(), at({ writes: ["POST http://127.0.0.1:7000/shem/order/k/pay"] })).join(), /wrote on its own/)
    assert.deepStrictEqual(judge("Enter", at(), at({ writes: ["POST http://127.0.0.1:7000/shem/order/k/pay"] })), [])
    assert.deepStrictEqual(judge("j", at({ writes: ["POST x"] }), at({ writes: ["POST x"] })), [], "only what this step sent")
  })
})

describe("the probe's read of a page that may be leaving (ticket 589)", () => {
  it("only a read cut by a navigation means leaving; any other failure is its own", () => {
    assert.isTrue(isLeavingError("page.evaluate: Execution context was destroyed, most likely because of a navigation"))
    assert.isTrue(isLeavingError("frame.evaluate: Frame was detached"))
    assert.isTrue(isLeavingError("Protocol error (Runtime.callFunctionOn): Cannot find context with specified id"))
    assert.isFalse(isLeavingError("page.evaluate: Target page, context or browser has been closed"))
    assert.isFalse(isLeavingError("page.evaluate: TypeError: undefined is not an object"))
    assert.isFalse(isLeavingError(""))
  })
})
