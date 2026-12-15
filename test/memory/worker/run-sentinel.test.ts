// senpi omo-senpi `components/memory/worker/run-sentinel.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 다른 테스트가 사용한 시간과 관계없이 이 테스트의 대기 시간을 설정한다.
import { afterEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { writeRunJsonAtomic } from "../../../src/memory/worker/run-artifacts"
import { waitForRunCompletion, waitForRunSentinel } from "../../../src/memory/worker/run-sentinel"
import { remainingTestTime, useTestTimeout } from "../facts/test-deadline.test-support"

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

describe("run completion sentinel", () => {
  test("#given an armed outcome watcher #when its observer cancels #then it releases without a sentinel", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "run-sentinel-abort-"))
    roots.push(runDir)
    const controller = new AbortController()
    const pending = waitForRunSentinel(join(runDir, "outcome.json"), Date.now() + 60_000, Date.now, controller.signal)
    controller.abort()
    expect(await pending).toBe("timeout")
  })

  test("#given a missing watch directory #when the watcher cannot start #then the bounded fallback reaches timeout", async () => {
    const path = join(tmpdir(), "missing-run-sentinel", "outcome.json")

    const result = await waitForRunSentinel(path, 0, () => 0)

    expect(result).toBe("timeout")
  })

  test("#given a stale prior-attempt outcome #when the current attempt publishes #then only the matching attempt completes", async () => {
    useTestTimeout(5_000)
    const runDir = await mkdtemp(join(tmpdir(), "run-completion-sentinel-"))
    roots.push(runDir)
    const outcomePath = join(runDir, "outcome.json")
    const launchPath = join(runDir, "launch.json")
    await writeRunJsonAtomic(outcomePath, { version: 1, runId: "run-1", attempt: 1 })

    const completion = waitForRunCompletion(
      outcomePath,
      launchPath,
      () => (JSON.parse(readFileSync(outcomePath, "utf8")) as { attempt?: number }).attempt === 2,
      Date.now() + remainingTestTime(),
      Date.now,
    )
    await writeRunJsonAtomic(outcomePath, { version: 1, runId: "run-1", attempt: 2 })

    expect(await completion).toBe("present")
  }, 5_000)
})
