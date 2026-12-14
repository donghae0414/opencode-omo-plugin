import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { FactsFailureStore } from "../../../src/memory/core/facts/failures-store"
import { factsQueuePaths } from "../../../src/memory/core/facts/schema"
import { FactsExtractorRunner } from "../../../src/memory/facts/facts-runner"
import { readdir } from "node:fs/promises"
import { pruneTerminalFactsRuns } from "../../../src/memory/facts/facts-run-prune"
import { fixture, runnerOptions } from "./facts-runner.test-support"
import { seedTerminalRun } from "./facts-run-prune.test-support"

describe("facts failure streak parking", () => {
  test("#given five consecutive failing runs #when each finalizes #then the endpoint parks with a null eligibility", async () => {
    // given
    const { root, identity, queue } = await fixture()
    const store = new FactsFailureStore({ identityPaths: identity.paths })

    // when
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const runner = new FactsExtractorRunner(
        runnerOptions(root, identity, queue, "fail", {
          now: () => new Date(`2026-08-1${attempt}T12:00:00.000Z`),
        }),
      )
      expect((await runner.launchPending()).status).toBe("failed")
    }

    // then
    const state = await store.readFailures()
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]).toMatchObject({ state: "parked", streak: 5, nextEligibleAt: null })
    expect(await queue.listPending()).toHaveLength(0)
    expect(await readdir(factsQueuePaths(identity.paths).parkedDir)).toHaveLength(1)
  }, 60_000)

  test("#given retention keeps freeing the attempt name #when six launches fail #then the streak still parks the endpoint", async () => {
    // given: the incident shape - retention evicts this digest's only run, so the retry reserves
    // the SAME `facts-<digest>-1` name. A run-name failure identity would read every genuine
    // failure as a crash replay of the pruned run and pin the streak at 1 forever.
    const { root, identity, queue } = await fixture()
    const store = new FactsFailureStore({ identityPaths: identity.paths })
    const names: string[] = []
    const statuses: string[] = []

    // when: six launches, each followed by a busier digest's newer run taking the always-kept
    // newest slot, so pruning removes this digest's trace before the next attempt.
    for (let cycle = 1; cycle <= 6; cycle += 1) {
      const runner = new FactsExtractorRunner(
        runnerOptions(root, identity, queue, "fail", {
          now: () => new Date(`2026-08-${10 + cycle}T12:00:00.000Z`),
        }),
      )
      statuses.push((await runner.launchPending()).status)
      const runs = await readdir(join(identity.paths.facts, "runs"))
      names.push(...runs.filter((name) => !name.startsWith("facts-busier-")))
      await seedTerminalRun({
        factsDir: identity.paths.facts,
        runId: `facts-busier-${cycle}`,
        finishedAt: `2026-08-${10 + cycle}T13:00:00.000Z`,
      })
      await pruneTerminalFactsRuns({
        factsDir: identity.paths.facts,
        locksDir: identity.paths.locks,
        keepLast: 1,
      })
      expect(await readdir(join(identity.paths.facts, "runs"))).toEqual([`facts-busier-${cycle}`])
    }

    // then: the freed name IS handed back every cycle, yet five real failures still park the
    // endpoint and the sixth launch is refused instead of relaunching forever.
    expect(new Set(names).size).toBe(1)
    expect(statuses).toEqual(["failed", "failed", "failed", "failed", "failed", "empty"])
    const state = await store.readFailures()
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]).toMatchObject({ streak: 5, state: "parked", nextEligibleAt: null })
  }, 60_000)

})
