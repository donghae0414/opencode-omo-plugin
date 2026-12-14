import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { FactsFailureStore } from "../../../src/memory/core/facts/failures-store"
import { FactsQueue } from "../../../src/memory/core/facts/queue"
import { GitMemoryRepo } from "../../../src/memory/core/git/repo"
import { buildDefaultSeedFiles } from "../../../src/memory/core/seeds/seeds"
import { factsQueuePaths } from "../../../src/memory/core/facts/schema"
import { FactsExtractorRunner, type FactsExtractorRunnerOptions } from "../../../src/memory/facts/facts-runner"
import { enqueue, findTool, fixture, onlyRunDir, runnerOptions } from "./facts-runner.test-support"
import { writeRunJsonAtomic } from "../../../src/memory/facts/worker/run-artifacts"
describe("facts launch ownership", () => {
  test("#given two independent runners #when they launch the same pending entry concurrently #then only one child claims it", async () => {
    // given
    const { root, identity, queue } = await fixture()
    const repo = new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.id })
    await repo.init({ seedFiles: buildDefaultSeedFiles() })
    let starts = 0
    const childStarted = Promise.withResolvers<void>()
    const childReleased = Promise.withResolvers<void>()
    const launch: FactsExtractorRunnerOptions["launch"] = async (input) => {
        starts += 1
        childStarted.resolve()
        await childReleased.promise
        const tool = findTool(input, "record_fact")
        const recorded = await tool.execute({
          scope: "project",
          text: "The project uses Bun.",
          date: "2026-08-10",
        })
        expect(recorded.isError).not.toBe(true)
        return { status: "completed" }
    }
    const options = runnerOptions(root, identity, queue, "fact", { launch })
    const first = new FactsExtractorRunner(options)
    const second = new FactsExtractorRunner({ ...options, launch })

    // when
    const firstLaunch = first.launchPending()
    const secondLaunch = second.launchPending()
    await childStarted.promise
    childReleased.resolve()
    const results = await Promise.all([firstLaunch, secondLaunch])

    // then
    expect(starts).toBe(1)
    expect(results.filter((result) => result.status === "committed")).toHaveLength(1)
    expect(await queue.listPending()).toHaveLength(0)
  }, 30_000)
})

describe("resolved-model facts launch", () => {
  test("#given no facts deadline override #when the batch launches #then the ledger deadline is fifteen minutes after launch", async () => {
    // given
    const { root, identity, queue } = await fixture()
    const { deadlineMs: _deadlineMs, ...withoutDeadline } = runnerOptions(root, identity, queue, "fact", {})
    const runner = new FactsExtractorRunner(withoutDeadline)

    // when
    const result = await runner.launchPending()
    const runDir = await onlyRunDir(identity)
    const ledger = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8")) as {
      hardDeadlineAt: number
      startedAt: string
    }

    // then
    expect(result.status).toBe("committed")
    expect(ledger.hardDeadlineAt - Date.parse(ledger.startedAt)).toBe(15 * 60_000)
  }, 30_000)
  test("#given the selected model cannot resolve #when pending facts are launched #then no child spawns and the queue stays intact with one warning", async () => {
    // given
    const { root, identity, queue } = await fixture()
    const warnings: string[] = []
    const runner = new FactsExtractorRunner(runnerOptions(root, identity, queue, "empty", {
      resolveModel: async () => ({ kind: "unavailable", cause: "model unavailable" }),
      launch: async () => { throw new Error("must not launch without a model") },
      logger: { warn: (message) => warnings.push(message) },
    }))

    // when
    const result = await runner.launchPending()

    // then
    expect(result.status).toBe("skipped")
    expect(warnings).toHaveLength(1)
    expect(await queue.listPending()).toHaveLength(1)
  }, 30_000)
  test("#given two pending queue entries #when one launch runs #then the supervised child consumes all entries in one trailer-bearing commit", async () => {
    // given
    const { root, identity, queue } = await fixture()
    await enqueue(queue, identity, "session-2", "m2", "The project uses TypeScript.")
    const runner = new FactsExtractorRunner(
      runnerOptions(root, identity, queue, "fact", {
        createBatchId: () => "11111111-1111-4111-8111-111111111111",
      }),
    )

    // when
    const result = await runner.launchPending()

    // then
    expect(result.status).toBe("committed")
    expect(await queue.listPending()).toHaveLength(0)
    const repo = new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.id })
    const [commit] = await repo.log({ limit: 1 })
    expect(commit?.trailers["Generated-By"]).toBe("facts-extractor")
    expect(commit?.trailers["Omo-Facts-Batch"]).toBe("11111111-1111-4111-8111-111111111111")
    expect(await readFile(join(identity.paths.repo, "notes/facts/2026-08.md"), "utf8")).toContain(
      "fixture consumed 2 queue entries",
    )
    const runDir = await onlyRunDir(identity)
    const ledger = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8"))
    expect(JSON.parse(await readFile(join(runDir, "final.json"), "utf8"))).toMatchObject({ outcome: "committed" })
    expect(JSON.parse(await readFile(join(runDir, "outcome.json"), "utf8"))).toMatchObject({ childExit: { code: 0 } })
    expect(ledger.applyRecovery).toMatchObject({
      version: 1,
      batchId: "11111111-1111-4111-8111-111111111111",
      headBeforeApply: ledger.headBeforeApply,
      people: { enabled: false, maxEntries: 40, maxEntryChars: 200 },
    })
    expect(ledger.applyRecovery.recordsHash).toMatch(/^[0-9a-f]{64}$/)
    expect(ledger.applyRecovery.paths.map((entry: { path: string }) => entry.path)).toEqual(
      [...ledger.applyRecovery.paths].map((entry: { path: string }) => entry.path).sort(),
    )
  }, 90_000)

  test("#given the launch port reports a deadline #when the run finalizes #then timedOut is durable and finalization records deadline failure", async () => {
    // given
    const { root, identity, queue } = await fixture()
    const runner = new FactsExtractorRunner(runnerOptions(root, identity, queue, "timeout", { deadlineMs: 5 }))

    // when
    const result = await runner.launchPending()
    const runDir = await onlyRunDir(identity)

    // then
    expect(result.status).toBe("failed")
    expect(JSON.parse(await readFile(join(runDir, "outcome.json"), "utf8"))).toMatchObject({
      timedOut: true,
      childExit: { code: null },
    })
    expect(JSON.parse(await readFile(join(runDir, "final.json"), "utf8"))).toMatchObject({ outcome: "failed" })
  }, 30_000)

  test("#given facts attempt two has a stale attempt-one outcome #when reconciled before the shared deadline #then the retry remains active", async () => {
    // given
    const { root, identity, queue } = await fixture()
    const runDir = join(identity.paths.facts, "runs", "facts-retry")
    await mkdir(runDir, { recursive: true })
    await writeRunJsonAtomic(join(runDir, "ledger.json"), {
      version: 1,
      runId: "facts-retry",
      kind: "facts",
      attempt: 2,
      model: "omo-mock/mock-1",
      startedAt: "2026-08-10T12:00:00.000Z",
      hardDeadlineAt: Date.parse("2026-08-10T12:01:00.000Z"),
      terminationGraceMs: 100,
      deadlineAt: Date.parse("2026-08-10T12:01:00.100Z"),
      batchId: "11111111-1111-4111-8111-111111111111",
      queued: [],
    })
    await writeRunJsonAtomic(join(runDir, "outcome.json"), {
      version: 1,
      runId: "facts-retry",
      attempt: 1,
      finishedAt: "2026-08-10T12:00:01.000Z",
      childExit: { code: 1, signal: null },
      timedOut: false,
    })
    const warnings: string[] = []
    const runner = new FactsExtractorRunner(
      runnerOptions(root, identity, queue, "fact", {
        logger: {
          warn: (message) => {
            warnings.push(message)
          },
        },
      }),
    )

    // when
    const result = await runner.reconcilePending()

    // then
    expect(result.status).toBe("active")
    expect(warnings).toEqual([])
    expect(await queue.listPending()).toHaveLength(1)
    expect(existsSync(join(runDir, "final.json"))).toBe(false)
  }, 30_000)

  test("#given a commit lands before queue cleanup crashes #when a fresh runner reconciles #then the batch receipt prevents a duplicate commit", async () => {
    // given
    const { root, identity, queue } = await fixture()
    class FlakyQueue extends FactsQueue {
      private fail = true
      override async markConsumed(entries: Parameters<FactsQueue["markConsumed"]>[0]): Promise<void> {
        if (this.fail) {
          this.fail = false
          throw new Error("injected cleanup crash")
        }
        return super.markConsumed(entries)
      }
    }
    const flaky = new FlakyQueue({ identityPaths: identity.paths })
    const first = new FactsExtractorRunner(runnerOptions(root, identity, flaky, "fact"))
    await expect(first.launchPending()).rejects.toThrow("injected cleanup crash")
    const runDir = await onlyRunDir(identity)
    expect(await readFile(join(runDir, "final.json"), "utf8").catch(() => undefined)).toBeUndefined()
    await writeFile(join(identity.paths.repo, "foreign.md"), "parent bytes\n")

    // when: receipt probing must win before dirty-state recovery classification
    const recovered = new FactsExtractorRunner(runnerOptions(root, identity, queue, "fact"))
    const result = await recovered.reconcilePending()

    // then
    expect(result.status).toBe("empty")
    expect(await queue.listPending()).toHaveLength(0)
    const repo = new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.id })
    expect((await repo.log()).filter((commit) => commit.trailers["Omo-Facts-Batch"] !== undefined)).toHaveLength(1)
    expect(await readFile(join(identity.paths.repo, "foreign.md"), "utf8")).toBe("parent bytes\n")
    expect(JSON.parse(await readFile(join(runDir, "final.json"), "utf8"))).toMatchObject({ outcome: "committed" })
  }, 30_000)

  test("#given a legacy dirty run without an envelope #when retried after cleanup #then it fails closed, retains queue watermarks, and later commits", async () => {
    const { root, identity, queue } = await fixture()
    const paths = factsQueuePaths(identity.paths)
    const cursorPath = paths.cursorPath("session-1")
    const cursorBefore = await readFile(cursorPath, "utf8")
    const consumedBefore = await readFile(paths.consumedPath, "utf8").catch(() => undefined)
    let injectDirty = true
    const first = new FactsExtractorRunner(
      runnerOptions(root, identity, queue, "fact", {
        withWriterLock: async (operation) => {
          if (injectDirty) {
            injectDirty = false
            await writeFile(join(identity.paths.repo, "foreign.md"), "parent bytes\n")
          }
          return operation()
        },
      }),
    )

    const blocked = await first.launchPending()

    expect(blocked.status).toBe("parent_dirty")
    expect(await queue.listPending()).toHaveLength(1)
    expect(await readFile(cursorPath, "utf8")).toBe(cursorBefore)
    expect(await readFile(paths.consumedPath, "utf8").catch(() => undefined)).toBe(consumedBefore)
    const firstRun = await onlyRunDir(identity)
    expect(JSON.parse(await readFile(join(firstRun, "final.json"), "utf8"))).toMatchObject({ outcome: "parent_dirty" })
    expect(JSON.parse(await readFile(join(firstRun, "ledger.json"), "utf8")).applyRecovery).toBeUndefined()

    await rm(join(identity.paths.repo, "foreign.md"))
    // The blocked run recorded a one-minute backoff; the retry clock clears that window.
    const retried = await new FactsExtractorRunner(
      runnerOptions(root, identity, queue, "fact", {
        now: () => new Date("2026-08-10T12:01:00.000Z"),
      }),
    ).launchPending()

    expect(retried.status).toBe("committed")
    expect(await queue.listPending()).toHaveLength(0)
    expect((await readdir(join(identity.paths.facts, "runs"))).length).toBe(2)
  }, 30_000)

  test("#given a valid empty extraction #when finalized #then no commit lands and the queue is consumed as no_facts", async () => {
    // given
    const { root, identity, queue } = await fixture()
    const runner = new FactsExtractorRunner(runnerOptions(root, identity, queue, "empty"))

    // when
    const result = await runner.launchPending()

    // then
    expect(result.status).toBe("no_facts")
    expect(await queue.listPending()).toHaveLength(0)
    const runDir = await onlyRunDir(identity)
    expect(JSON.parse(await readFile(join(runDir, "final.json"), "utf8"))).toMatchObject({ outcome: "no_facts" })
  }, 30_000)

  test("#given a schema-invalid project record carrying person #when finalized #then the queue is retained", async () => {
    // given
    const { root, identity, queue } = await fixture()
    const runner = new FactsExtractorRunner(runnerOptions(root, identity, queue, "malformed"))

    // when
    const result = await runner.launchPending()

    // then
    expect(result.status).toBe("failed")
    expect(await queue.listPending()).toHaveLength(1)
    const runDir = await onlyRunDir(identity)
    expect(JSON.parse(await readFile(join(runDir, "final.json"), "utf8"))).toMatchObject({ outcome: "failed" })
  }, 30_000)
})
