// senpi omo-senpi `components/memory/memory-usage-wiring.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: opencode execute.before의 입력과 메모리 ID 컨텍스트를 onToolCall에 넘긴다.
import { describe, expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { readMemoryUsageLedger, memoryUsagePaths } from "../../src/memory/memory-usage-ledger.ts"
import { MemoryUsageTracker } from "../../src/memory/memory-usage-tracker.ts"
import { registerMemoryUsage } from "../../src/memory/memory-usage-wiring.ts"
import { fixture } from "./memory-usage.test-support"

describe("registerMemoryUsage", () => {
  test("#given a read tool and an identity passed separately from the payload #when dispatched then flushed #then the memory ledger records the read", async () => {
    // 준비
    const { context, repoDir } = await fixture()
    const { trackers, onToolCall } = registerMemoryUsage({
      resolveCwd: () => repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })

    // 실행
    onToolCall(context, { toolName: "read", input: { path: "reference/project/foo.md" } })
    const tracker = trackers.get(context.identity)
    await tracker?.flush()

    // 확인
    const ledger = await readMemoryUsageLedger(memoryUsagePaths(context.identityPaths).ledgerPath)
    expect(ledger["reference/project/foo.md"]).toEqual({ count: 1, lastUsedAt: "2026-01-15T10:00:00.000Z" })
  })

  test("#given a read tool targeting reference/project/foo.md #when dispatched then flushed #then foo.md.count is 1", async () => {
    const { context, repoDir } = await fixture()
    const { trackers, onToolCall } = registerMemoryUsage({
      resolveCwd: () => repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })
    onToolCall(context, { toolName: "read", input: { path: join(repoDir, "reference", "project", "foo.md") } })
    const tracker = trackers.get(context.identity)
    await tracker?.flush()
    const ledger = await readMemoryUsageLedger(memoryUsagePaths(context.identityPaths).ledgerPath)
    expect(ledger["reference/project/foo.md"]).toEqual({ count: 1, lastUsedAt: "2026-01-15T10:00:00.000Z" })
  })

  test("#given a read tool targeting system/persona.md #when dispatched then flushed #then ledger is empty (system excluded)", async () => {
    const { context, repoDir } = await fixture()
    const { trackers, onToolCall } = registerMemoryUsage({
      resolveCwd: () => repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })
    onToolCall(context, { toolName: "read", input: { path: join(repoDir, "system", "persona.md") } })
    const tracker = trackers.get(context.identity)
    await tracker?.flush()
    const ledger = await readMemoryUsageLedger(memoryUsagePaths(context.identityPaths).ledgerPath)
    expect(Object.keys(ledger)).toEqual([])
  })

  test("#given a read tool targeting .tmp/scratch.md #when dispatched then flushed #then ledger is empty (.tmp excluded)", async () => {
    const { context, repoDir } = await fixture()
    const { trackers, onToolCall } = registerMemoryUsage({
      resolveCwd: () => repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })
    onToolCall(context, { toolName: "read", input: { path: join(repoDir, ".tmp", "scratch.md") } })
    const tracker = trackers.get(context.identity)
    await tracker?.flush()
    const ledger = await readMemoryUsageLedger(memoryUsagePaths(context.identityPaths).ledgerPath)
    expect(Object.keys(ledger)).toEqual([])
  })

  test("#given a write tool targeting reference/project/foo.md #when dispatched then flushed #then ledger is empty (only read tools tracked)", async () => {
    const { context, repoDir } = await fixture()
    const { trackers, onToolCall } = registerMemoryUsage({
      resolveCwd: () => repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })
    onToolCall(context, { toolName: "write", input: { path: join(repoDir, "reference", "project", "foo.md") } })
    const tracker = trackers.get(context.identity)
    await tracker?.flush()
    const ledger = await readMemoryUsageLedger(memoryUsagePaths(context.identityPaths).ledgerPath)
    expect(Object.keys(ledger)).toEqual([])
  })

  test("#given a read tool targeting a path outside the repo #when dispatched then flushed #then ledger is empty", async () => {
    const { context, repoDir } = await fixture()
    const { trackers, onToolCall } = registerMemoryUsage({
      resolveCwd: () => repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })
    onToolCall(context, { toolName: "read", input: { path: "/tmp/some-other-file.md" } })
    const tracker = trackers.get(context.identity)
    await tracker?.flush()
    const ledger = await readMemoryUsageLedger(memoryUsagePaths(context.identityPaths).ledgerPath)
    expect(Object.keys(ledger)).toEqual([])
  })
})

describe("memory usage flush failures", () => {
  test("#given an unavailable ledger lock directory #when the tracked batch flushes #then the failure is logged without rejecting", async () => {
    const { paths, repoDir } = await fixture()
    const blocker = join(repoDir, "lock-parent")
    await writeFile(blocker, "not a directory")
    const warnings: string[] = []
    const tracker = new MemoryUsageTracker({
      paths: { ...paths, lockPath: join(blocker, "memory-usage.lock") },
      repoDir,
      logger: {
        debug: () => {},
        info: () => {},
        error: () => {},
        warn: (message) => {
          warnings.push(message)
        },
      },
    })
    tracker.recordRead(join(repoDir, "reference", "project", "foo.md"))
    await expect(tracker.flush()).resolves.toBeUndefined()
    expect(warnings).toEqual(["memory-usage ledger flush failed"])
  })
})
