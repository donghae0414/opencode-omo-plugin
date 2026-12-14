// senpi omo-senpi `components/memory/worker/ledger-deadline-reader.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { describe, expect, test } from "bun:test"

import { createLedgerDeadlineReader } from "../../../src/memory/worker/ledger-deadline-reader"

describe("parent completion deadline from the run ledger", () => {
  test("#given a queued ledger then an admitted one #when read #then there is no deadline until admission", () => {
    let ledger = JSON.stringify({ queued: true, deadlineAt: 100 })
    const read = createLedgerDeadlineReader("/run", 5, () => ledger)
    expect(read()).toBeUndefined()
    ledger = JSON.stringify({ queued: false, deadlineAt: 200 })
    expect(read()).toBe(205)
  })

  // 타이머나 감시 콜백에서 읽기에 실패해도 예외를 내지 않고 마지막 유효 값을 유지한다.
  test("#given the ledger read fails after a good read #when read again #then it keeps the last deadline instead of throwing", () => {
    let fail = false
    const read = createLedgerDeadlineReader("/run", 5, () => {
      if (fail) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" })
      return JSON.stringify({ queued: false, deadlineAt: 200 })
    })
    expect(read()).toBe(205)
    fail = true
    expect(() => read()).not.toThrow()
    expect(read()).toBe(205)
  })

  test("#given a torn ledger #when read #then it does not throw", () => {
    const read = createLedgerDeadlineReader("/run", 5, () => '{"queued": fal')
    expect(() => read()).not.toThrow()
  })
})
