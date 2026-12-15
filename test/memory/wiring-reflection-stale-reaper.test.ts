// omo 원본 omo-senpi `components/memory/wiring-reflection-stale-reaper.test.ts`(oh-my-openagent 2253abb938)의
// scheduler lock 대기 테스트(#12355)를 옮겼다. 같은 파일의 다른 사례는 옮기지 않았다.
// 바꾼 점: omo fixture는 가짜 runtime의 reservation port(`readState`·`complete`만 있음)로 읽기를 관찰한다. 여기는 실제
// runtime이 reconcile한다. 실제 store는 `setAsidePending`·`promotePending`도 scheduler lock을 잡으므로, 모든 lock 읽기가 지나는
// `ReflectionReservationStore`의 `locked`를 관찰한다. stale run은 settle하는 세션과 다른 대화의 것이다.
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { spawn } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"

import { TranscriptJournal } from "../../src/memory/core/journal/store"
import { acquireLock } from "../../src/memory/core/locks/acquire"
import { LockContentionError } from "../../src/memory/core/locks/acquire-core"
import { reflectionSchedulerLockPath } from "../../src/memory/core/locks/domains"
import { releaseLock } from "../../src/memory/core/locks/lock-owner"
import { createLockRecord } from "../../src/memory/core/locks/lock-record"
import { ReflectionReservationStore } from "../../src/memory/core/reflection/reservation"
import { settleFixture } from "./wiring-settle.test-support"

type Fixture = Awaited<ReturnType<typeof settleFixture>>

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// 살아 있는 프로세스가 아닌 것이 확실한 pid이다. 이미 끝난 자식의 pid이다.
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" })
  const pid = child.pid
  if (pid === undefined) throw new Error("child did not start")
  await new Promise<void>((resolve) => child.once("exit", () => resolve()))
  return pid
}

function storeOf(item: Fixture): ReflectionReservationStore {
  const journal = new TranscriptJournal({ journalDir: join(item.identity.paths.transcripts, "conversation-a") })
  return new ReflectionReservationStore({
    identity: { id: item.identity.identity, safeSlug: item.identity.identity, paths: item.identity.paths },
    config: { stepCount: 1_000, onCompaction: false },
    getJournal: async () => journal,
    createRunId: () => "reflection-run-64",
  })
}

// 사례 A: reservation을 잡은 launcher가 자식을 시작하기 전에 죽었다.
async function launchInterrupted(item: Fixture): Promise<string> {
  const journal = new TranscriptJournal({ journalDir: join(item.identity.paths.transcripts, "conversation-a") })
  await journal.reconcile([
    { kind: "user", messageId: "user-1", text: "remember" },
    { kind: "assistant", messageId: "assistant-1", textBlocks: ["noted"] },
  ])
  const snapshot = await journal.captureReflectionSnapshot()
  if (snapshot === null) throw new Error("expected a snapshot")
  const reserved = await storeOf(item).tryReserve({
    trigger: "manual",
    conversationIds: ["conversation-a"],
    snapshots: [{ conversationId: "conversation-a", snapshot }],
  })
  if (reserved.status !== "active") throw new Error(`expected an active reservation, got ${reserved.status}`)
  const activePath = join(item.identity.paths.reflection, "active.lock")
  const active = JSON.parse(await readFile(activePath, "utf8")) as Record<string, unknown>
  await writeFile(
    activePath,
    JSON.stringify({
      ...active,
      launcherPid: await deadPid(),
      launcherHostname: hostname(),
      launcherProcessStart: null,
      reservedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    }),
    { mode: 0o600 },
  )
  return reserved.run.runId
}

describe("the stale reflection-lock reaper in a session (#11976)", () => {
  test("#given case A and a concurrent reservation read holding the scheduler lock #when the session's first turn settles #then the pass waits for the lock instead of deferring, and the lock is released", async () => {
    // 준비
    const item = await settleFixture("agent-test")
    cleanups.push(() => item.wiring.stop())
    const runId = await launchInterrupted(item)
    const lockPath = reflectionSchedulerLockPath(item.identity.paths.locks)
    const reader = await createLockRecord("reflection-scheduler")
    await acquireLock(lockPath, reader)
    let released: Promise<boolean> | undefined
    const release = (): Promise<boolean> => (released ??= releaseLock(lockPath, reader))
    cleanups.push(release)
    const contention: Array<number | undefined> = []
    type Locked = (...args: [unknown, unknown, unknown, { readonly waitTimeoutMs?: number } | undefined]) => Promise<unknown>
    const prototype = ReflectionReservationStore.prototype as unknown as { locked: Locked }
    const realLocked = prototype.locked
    const locked = spyOn(prototype, "locked").mockImplementation(function (this: unknown, ...args) {
      const waitTimeoutMs = args[3]?.waitTimeoutMs
      // 기다리는 pass에는 동시 읽기가 끝난다. 미루는 pass는 아직 잡힌 lock을 만난다.
      if (waitTimeoutMs !== 0) void release()
      return realLocked.apply(this, args).catch((error: unknown) => {
        if (error instanceof LockContentionError) contention.push(waitTimeoutMs)
        throw error
      })
    })
    cleanups.push(async () => locked.mockRestore())

    // 실행
    try {
      await item.turn()
      await item.wiring.settledAll()
    } finally {
      await release()
    }
    locked.mockRestore()

    // 확인
    expect(contention).toEqual([])
    expect((await storeOf(item).readState()).active?.runId).not.toBe(runId)
    expect(
      JSON.parse(await readFile(join(item.identity.paths.reflection, "runs", runId, "abandoned.json"), "utf8")),
    ).toMatchObject({ reason: "launch_interrupted" })
  }, 30_000)
})
