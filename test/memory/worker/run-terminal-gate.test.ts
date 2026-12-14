// senpi omo-senpi `components/memory/worker/run-terminal-gate.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { describe, expect, test } from "bun:test"
import type { AcquireLockOptions } from "../../../src/memory/core/locks/acquire-core"
import type { LockRecord } from "../../../src/memory/core/locks/lock-record"

import { withRunTerminalGate } from "../../../src/memory/worker/run-terminal-gate"

describe("run terminalization gate", () => {
  test("#given a live terminal claimant #when outcome publication waits #then lock contention has no elapsed-time cutoff", async () => {
    let observed: AcquireLockOptions | undefined
    const lock = async <T>(
      _path: string,
      _record: LockRecord,
      operation: () => Promise<T>,
      options: AcquireLockOptions,
    ): Promise<T> => {
      observed = options
      return operation()
    }
    const record: LockRecord = {
      pid: 123,
      process_start: "fixture",
      hostname: "fixture",
      nonce: "fixture",
      created_at: "2026-08-16T00:00:00.000Z",
      purpose: "reflection-finalize",
      run_id: "run-1",
    }

    const value = await withRunTerminalGate(
      "/tmp/run-1",
      "run-1",
      async () => "published",
      lock,
      async () => record,
    )

    expect(value).toBe("published")
    expect(observed?.waitTimeoutMs).toBe(Number.POSITIVE_INFINITY)
  })
})
