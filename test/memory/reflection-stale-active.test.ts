// senpi omo-senpi `components/memory/reflection-stale-active.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: sidecar 로딩 실패 검사를 제외했다. 잠금이 없어도 조정하는지 실제 reaper로 검사한다.
import { describe, expect, onTestFinished, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { reconcileThroughStaleLockReaper } from "../../src/memory/reflection-stale-active.ts"

describe("reconcileThroughStaleLockReaper", () => {
  test("reconciles once even when the runtime has no stale lock", async () => {
    const runtimeDir = await mkdtemp(join(tmpdir(), "reflection-no-stale-lock-"))
    onTestFinished(() => rm(runtimeDir, { recursive: true, force: true }))
    const calls: string[] = []

    await reconcileThroughStaleLockReaper({ runtimeDir, reconcile: async () => { calls.push("reconcile") } })

    expect(calls).toEqual(["reconcile"])
  })
})
