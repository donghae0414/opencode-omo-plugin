// senpi omo-senpi `components/memory/worker/run-finalization-integration-hold.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 비동기 모델 레지스트리 포트를 사용한다.
import { readSettings } from "../../../src/options"
import { memoryConfig } from "../../../src/memory/worker/config"
import { afterEach, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { readdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { REFLECTION_ORPHAN_GRACE_MS } from "../../../src/memory/core/reflection/orphan-sweep"

import { REFLECTION_COMPLETION_ENTRY_TYPE, type ReflectionLiveSession } from "../../../src/memory/worker/completion"
import { finalizeRecordedOutcome } from "../../../src/memory/worker/run-finalization"
import {
  branchExists,
  cleanupFinalizationFixtures,
  startLedgerAfterReservation,
  finalizationFixture as fixture,
  runReceiptCount,
} from "./run-finalization.test-support"
import { reconcileReflectionRuns } from "../../../src/memory/worker/run-reconciliation"
import { parseReservationRunLedger } from "../../../src/memory/worker/reservation-run-ledger"
import { publishFinalizedReflectionRun } from "../../../src/memory/worker/runner-completion-publication"
import { requireFinalizedResult } from "../../../src/memory/worker/runner-finalization-result"

// 브랜치 시각은 실제 시계에서 오므로 한 시간 뒤에 정리 로직을 실행한다.
const BASE = Date.now() + 60 * 60_000
const DIRTY = "local.md"

type Item = Awaited<ReturnType<typeof fixture>>

afterEach(cleanupFinalizationFixtures)

function context(item: Item, now: number) {
  return {
    identity: item.identity,
    reservation: item.store,
    now: () => now,
    withWriterLock: async <T>(operation: () => Promise<T>) => operation(),
  }
}

async function heldFirst(item: Item) {
  await writeFile(join(item.repo.dir, DIRTY), "uncommitted\n")
  return await finalizeRecordedOutcome(context(item, BASE), item.runDir, item.ledger)
}

async function completionFiles(item: Item): Promise<readonly string[]> {
  const dir = join(item.identity.paths.reflection, "completions")
  return existsSync(dir) ? (await readdir(dir)).filter((name) => name.endsWith(".json")) : []
}

async function expectHeld(item: Item): Promise<void> {
  expect((await item.store.readState()).active?.runId).toBe("run-1")
  expect(existsSync(join(item.runDir, "final.json"))).toBe(false)
  expect(await completionFiles(item)).toEqual([])
  expect(existsSync(item.worktree.dir)).toBe(true)
  expect(await branchExists(item.repo.dir, item.worktree.branch)).toBe(true)
}

describe("reflection integration held by a dirty parent (#15414)", () => {
  test("#given a validated reflection and a dirty parent #when it finalizes #then the run stays open and the next pass after cleanup only integrates it", async () => {
    const item = await startLedgerAfterReservation(await fixture(false))
    const first = await heldFirst(item)
    expect(first?.outcome).toBe("parent_dirty")
    expect(first?.integrationPending?.notice?.detail).toContain(`?? ${DIRTY}`)
    await expectHeld(item)
    await rm(join(item.repo.dir, DIRTY))

    const results = await reconcileReflectionRuns({
      identity: item.identity,
      reservation: item.store,
      now: () => BASE + 1,
      withWriterLock: async (operation) => operation(),
    })

    expect(results).toEqual([{ runId: "run-1", outcome: "merged" }])
    expect(JSON.parse(await readFile(join(item.runDir, "final.json"), "utf8"))).toMatchObject({ outcome: "merged" })
    expect((await item.journal.getState()).reflected_completed_steps).toBe(1)
    expect(await runReceiptCount(item.repo.dir)).toBe(1)
    expect((await item.store.readState()).active).toBeUndefined()
    expect(existsSync(item.worktree.dir)).toBe(false)
    expect(await branchExists(item.repo.dir, item.worktree.branch)).toBe(false)
  })

  test("#given a held run #when it is finalized again while still dirty #then only the first deferral publishes the parent_dirty notice", async () => {
    const item = await startLedgerAfterReservation(await fixture(false))
    const entries: { readonly type: string; readonly data: unknown }[] = []
    const live: ReflectionLiveSession = {
      sessionId: "session-1",
      api: {
        appendEntry: (type, data) => {
          entries.push({ type, data })
        },
        registerEntryRenderer: () => undefined,
      },
    }
    const publish = (result: Awaited<ReturnType<typeof finalizeRecordedOutcome>>) =>
      publishFinalizedReflectionRun({
        result: requireFinalizedResult(result),
        options: {
          identity: item.identity,
          reservation: item.store,
          resolveModelRegistry: async () => undefined,
          loadConfig: () => memoryConfig(readSettings(undefined, () => undefined)),
          liveSession: () => live,
        },
        ensureRenderer: () => undefined,
        mergedMetadata: async () => ({}),
        warnedHealth: () => true,
      })

    const first = await publish(await heldFirst(item))
    const second = await publish(await finalizeRecordedOutcome(context(item, BASE + 1), item.runDir, item.ledger))

    expect(first).toMatchObject({ runId: "run-1", outcome: "parent_dirty", integrationPending: true })
    expect(second).toMatchObject({ runId: "run-1", outcome: "parent_dirty", integrationPending: true })
    expect(entries).toHaveLength(1)
    expect(entries[0]?.type).toBe(REFLECTION_COMPLETION_ENTRY_TYPE)
    expect(entries[0]?.data).toMatchObject({ runId: "run-1", outcome: "parent_dirty" })
    expect(JSON.stringify(entries[0]?.data)).toContain(`?? ${DIRTY}`)
    const ledger = parseReservationRunLedger(JSON.parse(await readFile(join(item.runDir, "ledger.json"), "utf8")))
    expect(ledger.integrationDeferredAt).toBe(BASE)
    await expectHeld(item)
  })

  test("#given a held run past the orphan grace of its branch #when reconciliation sweeps #then the open run keeps its validated worktree and branch", async () => {
    const item = await startLedgerAfterReservation(await fixture(false))
    await heldFirst(item)

    const results = await reconcileReflectionRuns({
      identity: item.identity,
      reservation: item.store,
      now: () => BASE + REFLECTION_ORPHAN_GRACE_MS - 1,
      withWriterLock: async (operation) => operation(),
    })

    expect(results).toEqual([{ runId: "run-1", outcome: "parent_dirty" }])
    await expectHeld(item)
  })
})
