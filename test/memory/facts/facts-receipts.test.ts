import { describe, expect, onTestFinished, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths, type MemoryIdentityPaths } from "../../../src/memory/core/identity/layout"
import { type MemoryReceiptInput } from "../../../src/memory/core/receipts/receipts"

import { reconcileFactsRuns } from "../../../src/memory/facts/facts-run-reconcile"
import { reserveFactsRunDir } from "../../../src/memory/facts/facts-run-storage"
import type { MemoryReceiptsPort } from "../../../src/memory/facts/receipts-port"
import { writeRunJsonAtomic } from "../../../src/memory/facts/worker/run-artifacts"


import { factsRun, NOW, read, target, writes } from "./facts-receipts.test-support"

describe("facts receipts", () => {
  test("#given a committed batch #when it succeeds #then one committed receipt carries the batch id and sha", async () => {
    // given
    const { paths, runDir, batchId } = await factsRun()

    // when
    await writes(paths).succeed(runDir, "facts-abc-1", "committed", { entries: [], targets: [] }, "f00d")

    // then
    expect(await read(paths)).toMatchObject([{ kind: "facts", batchId, event: "committed", sha: "f00d" }])
  })

  test("#given an empty extraction #when it succeeds #then the receipt says no_facts", async () => {
    // given
    const { paths, runDir } = await factsRun()

    // when
    await writes(paths).succeed(runDir, "facts-abc-1", "no_facts", { entries: [], targets: [] })

    // then
    expect((await read(paths)).map((receipt) => receipt.event)).toEqual(["no_facts"])
  })

  test("#given a failure that parks its endpoint #when recorded #then failed and parked receipts follow the sentinel", async () => {
    // given
    const { paths, runDir, batchId } = await factsRun()
    const order: Array<{ readonly event: string; readonly sentinel: boolean }> = []
    const port: MemoryReceiptsPort = {
      append: async (runtimeDir: string, input: MemoryReceiptInput) => {
        order.push({ event: input.event, sentinel: existsSync(join(runDir, "final.json")) })
        const { appendMemoryReceiptOnce } = await import("../../../src/memory/core/receipts/receipts")
        return appendMemoryReceiptOnce(runtimeDir, input)
      },
    }

    // when
    await writes(paths, port).fail({
      runDir,
      runId: "facts-abc-1",
      batchId,
      targets: [target],
      reason: "secret_like_content",
      detail: "refused",
    })

    // then
    expect(order).toEqual([
      { event: "failed", sentinel: true },
      { event: "parked", sentinel: true },
    ])
    expect(await read(paths)).toMatchObject([
      { batchId, event: "failed", reason: "secret_like_content" },
      { batchId, event: "parked", reason: "secret_like_content" },
    ])
  })

  test("#given a failure that only backs off #when recorded #then failed is receipted and parked is not", async () => {
    // given
    const { paths, runDir, batchId } = await factsRun()

    // when
    await writes(paths).fail({
      runDir,
      runId: "facts-abc-1",
      batchId,
      targets: [target],
      reason: "child_exit",
      detail: "exit 1",
    })

    // then
    expect((await read(paths)).map((receipt) => receipt.event)).toEqual(["failed"])
  })

  test("#given a run reconciliation cannot prove dead #when abandoned #then an abandoned receipt follows abandoned.json", async () => {
    // given
    const { paths, runDir, batchId } = await factsRun()
    const ledger = {
      version: 1 as const,
      runId: "facts-abc-1",
      kind: "facts" as const,
      startedAt: NOW.toISOString(),
      hardDeadlineAt: 1,
      terminationGraceMs: 1,
      deadlineAt: 2,
      batchId,
      queued: [],
    }

    // when
    await writes(paths).abandon(runDir, ledger, "unknown_liveness")

    // then
    expect(existsSync(join(runDir, "abandoned.json"))).toBe(true)
    expect(await read(paths)).toMatchObject([{ batchId, event: "abandoned", reason: "unknown_liveness" }])
  })

  test("#given a receipt write that fails #when the batch succeeds #then the run still finishes and final.json lands", async () => {
    // given
    const { paths, runDir } = await factsRun()
    const broken: MemoryReceiptsPort = {
      append: async () => {
        throw new Error("disk full")
      },
    }

    // when
    await writes(paths, broken).succeed(runDir, "facts-abc-1", "committed", { entries: [], targets: [] }, "f00d")

    // then
    expect(existsSync(join(runDir, "final.json"))).toBe(true)
    expect(await read(paths)).toEqual([])
  })

  test("#given a facts batch reserved for launch #when its run dir is claimed #then a launched receipt carries its batch id", async () => {
    // given
    const root = await mkdtemp(join(tmpdir(), "facts-receipts-launch-"))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const paths = buildIdentityPaths(root, "agent-test")

    // when
    const runDir = await reserveFactsRunDir({
      factsDir: paths.facts,
      locksDir: paths.locks,
      entries: [],
      batchId: "batch-launch",
      launchedAt: NOW.getTime(),
      receiptsDir: paths.runtime,
    })

    // then
    expect(runDir).toBeDefined()
    expect(await read(paths)).toMatchObject([{ kind: "facts", batchId: "batch-launch", event: "launched" }])
  })
})
