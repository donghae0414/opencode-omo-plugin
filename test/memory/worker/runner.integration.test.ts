// senpi omo-senpi `components/memory/worker/runner.integration.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: OpenCode 설정, 숨은 에이전트와 run 인자를 검사한다. 주석은 한국어로 쓴다.
import { afterEach, describe, expect, onTestFinished, setDefaultTimeout, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { GitMemoryRepo } from "../../../src/memory/core/git"

import type { PluginOptions } from "@opencode/plugin"

import { REFLECTION_COMPLETION_ENTRY_TYPE, REFLECTION_LAUNCHED_ENTRY_TYPE } from "../../../src/memory/worker/completion"
import { harness, assertWorktreesClean, cleanupRunnerHarnesses } from "./runner-integration.test-support"
import { restoreEnvironment } from "./environment-integrity.test-support"
import { readRunJson } from "../../../src/memory/worker/run-artifacts"
import { reconcileReflectionRuns } from "../../../src/memory/worker/run-reconciliation"

// 각 시나리오는 실제 Bun supervisor, bootstrap, 모델 자식과 Git을 구동한다. 부하가 큰 CI에서는 기본 5초가 모자란다. 검사는 이벤트로 진행한다.
setDefaultTimeout(60_000)

afterEach(cleanupRunnerHarnesses)

test("#given a host begins draining during sandbox preparation #when launch is declined #then it settles without a model retry or pending promotion", async () => {
  const originalEnv = { ...process.env }
  onTestFinished(() => restoreEnvironment(originalEnv))
  const item = await harness({
    childMode: "model-fallback",
    sandbox: async (args) => {
      await mkdir(generation, { recursive: true })
      await writeFile(join(generation, "drain-request.json"), "{}")
      const env = { ...args.env }
      delete env.SENPI_RPC_HOST_DAEMON_DIR
      delete env.SENPI_RPC_HOST_INSTANCE_ID
      return { ...args, env }
    },
  })
  const daemonDir = join(item.root, "test-daemon")
  const generation = join(daemonDir, "generations", "fixture-host")
  process.env.SENPI_RPC_HOST_DAEMON_DIR = daemonDir
  process.env.SENPI_RPC_HOST_INSTANCE_ID = "fixture-host"
  const pending = await item.store.tryReserve(item.run.request)
  expect(pending.status).toBe("pending")
  if (pending.status !== "pending") throw new Error("expected a pending reservation")

  const result = await item.runner.launch(item.run)

  expect(result).toMatchObject({ outcome: "failed", reason: "host_stopping" })
  expect(result.launch).toBeUndefined()
  expect(item.spawnCalls).toHaveLength(1)
  const runDir = join(item.identity.paths.reflection, "runs", item.run.runId)
  expect(existsSync(join(runDir, "launch.json"))).toBe(false)
  expect(existsSync(join(runDir, "outcome.json"))).toBe(false)
  expect(await readRunJson(join(runDir, "ledger.json"))).toMatchObject({
    launching: false,
    queued: false,
    finalizePhase: "settled",
  })
  expect(await readRunJson(join(runDir, "final.json"))).toMatchObject({ reason: "host_stopping" })
  expect(await item.store.readState()).toMatchObject({ pending: { runId: pending.run.runId } })
  expect((await item.store.readState()).active).toBeUndefined()
  await assertWorktreesClean(item)

  const promoted: string[] = []
  const reconcile = () =>
    reconcileReflectionRuns({
      identity: item.identity,
      reservation: item.store,
      launch: (run) => {
        promoted.push(run.runId)
      },
    })
  await reconcile()
  expect(promoted).toEqual([])
  expect((await item.store.readState()).pending?.runId).toBe(pending.run.runId)

  delete process.env.SENPI_RPC_HOST_INSTANCE_ID
  await reconcile()
  expect(promoted).toEqual([pending.run.runId])
})

describe("SenpiSubprocessRunner integration", () => {
  test("#given conflicting base and agent reflection settings #when launched #then execution uses the agent category merge and timeout", async () => {
    // 준비
    const memory = {
      reflection: {
        merge: "integration",
        category: "quick",
        timeout_minutes: 60,
        max_concurrent_runs: 2,
      },
      agents: {
        "agent-test": {
          reflection: {
            merge: "auto",
            category: "deep",
            timeout_minutes: 1,
          },
        },
      },
    }
    const config: PluginOptions = {
      memory,
      categories: {
        quick: { model: "base/model", variant: "minimal" },
        deep: { model: "override/model", variant: "high" },
      },
    }
    const runStartedAt = Date.now()
    const item = await harness({
      childMode: "commit",
      config,
      now: () => new Date(runStartedAt),
      models: [
        { provider: "base", id: "model" },
        { provider: "override", id: "model" },
      ],
    })

    // 실행
    const result = await item.runner.launch(item.run)

    // 검사
    expect(result.outcome).toBe("merged")
    const { category, conversationIds, model, thinking, mergePolicy, memoryRoot, maxConcurrentRuns } = item.spawnCalls[0] ?? {}
    expect({ category, conversationIds, model, thinking, mergePolicy, memoryRoot, maxConcurrentRuns }).toEqual({
      category: "deep",
      conversationIds: ["conversation-a"],
      model: "override/model",
      thinking: "high",
      mergePolicy: "auto",
      memoryRoot: item.root,
      maxConcurrentRuns: 2,
    })
    expect(item.spawnCalls[0]?.hardDeadlineAt).toBe(runStartedAt + 60_000)
  }, 60_000)

  test("#given a stub child that commits in its reflection worktree #when launched #then it merges records and advances the cursor without a toast", async () => {
    // 준비
    const item = await harness({ childMode: "commit" })
    const parent = new GitMemoryRepo({ dir: item.identity.paths.repo, agentId: item.identity.id })
    const headBefore = await parent.head()

    // 실행
    const result = await item.runner.launch(item.run)

    // 검사
    expect(result.outcome).toBe("merged")
    expect(await parent.head()).not.toBe(headBefore)
    expect(await readFile(join(item.identity.paths.repo, "system", "reflected.md"), "utf8")).toContain(
      "reflection stub",
    )
    expect((await item.journal.getState()).reflected_completed_steps).toBe(1)
    expect(item.api.entries.map((entry) => entry.customType)).toEqual([
      REFLECTION_LAUNCHED_ENTRY_TYPE,
      REFLECTION_COMPLETION_ENTRY_TYPE,
    ])
    expect(item.api.entries[0]).toEqual({
      customType: REFLECTION_LAUNCHED_ENTRY_TYPE,
      data: expect.objectContaining({
        schemaVersion: 1,
        runId: item.run.runId,
        identity: "agent-test",
        trigger: "step-count",
        category: "quick",
        conversationIds: ["conversation-a"],
        backlogSteps: 1,
      }),
    })
    expect(item.api.renderers.map((entry) => entry.customType)).toEqual(["senpi-memory.reflection-completion"])
    expect(item.notifications).toEqual([])
    expect(await readFile(item.preflightProbeLog, "utf8")).toBe("probe\n")
    expect(item.spawnCalls).toHaveLength(1)
    const spawn = item.spawnCalls[0]
    expect(spawn?.detached).toBe(true)
    expect(spawn?.cwd).toBe(spawn?.paths.worktree)
    expect(spawn?.env.MEMORY_DIR).toBe(spawn?.paths.worktree)
    expect(spawn?.env.TRANSCRIPT_PATH).toBe(spawn?.paths.transcript)
    expect(spawn?.env.SENPI_MEMORY_REFLECTION).toBe("1")
    if (!spawn) throw new Error("expected reflection child")
    expect(spawn.env.OPENCODE_OMO_REFLECTION_PERSONA).toBe(spawn.paths.persona)
    expect(spawn.env.OPENCODE_CONFIG_CONTENT).toBe('{"plugins":["-fixture-provider"]}')
    const childArgs = [
      "run", "--standalone", "--archived", "--format", "json", "--auto", "--agent", "memory-reflection", "-m",
      "omo-mock/mock-1#high", await readFile(spawn.paths.prompt, "utf8"),
    ]
    expect(spawn.args.slice(-childArgs.length)).toEqual(childArgs)
    expect(existsSync(join(spawn?.paths.sessionDir ?? "", "launch.json"))).toBe(false)
    expect(JSON.parse(await readFile(join(spawn?.paths.sessionDir ?? "", "outcome.json"), "utf8"))).toMatchObject({
      version: 1,
      runId: item.run.runId,
      childExit: { code: 0, signal: null },
      timedOut: false,
    })
    expect(JSON.parse(await readFile(join(spawn?.paths.sessionDir ?? "", "ledger.json"), "utf8"))).toMatchObject({
      version: 1,
      runId: item.run.runId,
      kind: "reflection",
      trigger: item.run.request.trigger,
      pid: expect.any(Number),
      childPid: expect.any(Number),
      deadlineAt: expect.any(Number),
      mergePolicy: "auto",
      worktreeDir: spawn?.paths.worktree,
    })
    expect(
      JSON.parse(await readFile(join(item.identity.paths.reflection, "completions", `${item.run.runId}.json`), "utf8")),
    ).toMatchObject({
      runId: item.run.runId,
      outcome: "merged",
      durationMs: expect.any(Number),
      mergedCommitSha: expect.stringMatching(/^[a-f0-9]{40}$/),
      filesChanged: 1,
      consecutiveFailures: 0,
      finishedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      delivery: { status: "consumed", sessionId: "conversation-a" },
    })
    await assertWorktreesClean(item)
  }, 60_000)

  test("#given a child sleeping beyond an injected hard deadline #when launched #then the process group times out and cleanup leaves the cursor retryable", async () => {
    // 준비
    const item = await harness({ childMode: "timeout", deadlineMs: 100, terminationGraceMs: 25 })

    // 실행
    const result = await item.runner.launch(item.run)

    // 검사
    expect(result).toMatchObject({ outcome: "timed_out", reason: "deadline_exceeded" })
    expect((await item.journal.getState()).reflected_completed_steps).toBe(0)
    expect((await item.store.readState()).active).toBeUndefined()
    await assertWorktreesClean(item)
  }, 60_000)

  test("#given empty categories and no quick model #when launched twice in one session #then both fail without spawning and only one unsuppressed warning appears", async () => {
    // 준비
    const item = await harness({ childMode: "commit", categoryAvailable: false })

    // 실행
    const first = await item.runner.launch(item.run)
    const second = await item.runner.launch(await item.reserveAgain())

    // 검사
    expect(first).toMatchObject({ outcome: "failed", reason: "category_unavailable" })
    expect(second).toMatchObject({ outcome: "failed", reason: "category_unavailable" })
    expect(item.spawnCalls).toHaveLength(0)
    expect(item.api.entries.every((entry) => entry.customType !== REFLECTION_LAUNCHED_ENTRY_TYPE)).toBe(true)
    expect(item.notifications).toHaveLength(1)
    expect(item.notifications[0]?.message).toContain('Category "quick"')
    expect((await item.journal.getState()).reflected_completed_steps).toBe(0)
  }, 60_000)

  test("#given a zero-exit child that modifies linked-worktree git administration #when completion validates #then it fails cleans up and leaves the cursor unmoved", async () => {
    // 준비
    const item = await harness({ childMode: "admin" })

    // 실행
    const result = await item.runner.launch(item.run)

    // 검사
    expect(result).toMatchObject({ outcome: "failed", reason: "completion_validation" })
    expect(result.detail).toContain("Git administration files were modified")
    expect((await item.journal.getState()).reflected_completed_steps).toBe(0)
    await assertWorktreesClean(item)
  }, 60_000)
})
