// senpi omo-senpi `components/memory/worker/run-reconciliation-sweep.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { afterEach, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"

import { createNodeGitExec } from "../../../src/memory/core/git/exec"
import { reflectionSchedulerLockPath } from "../../../src/memory/core/locks/domains"

import { reconcileReflectionRuns } from "../../../src/memory/worker/run-reconciliation"
import { writeRunJsonAtomic } from "../../../src/memory/worker/run-artifacts"
import {
  cleanupReconciliationFixtures,
  contendedReservation,
  reconciliationFixture as fixture,
  withinPhase,
} from "./run-reconciliation.test-support"

const exec = createNodeGitExec()
const HOUR_MS = 60 * 60_000

afterEach(cleanupReconciliationFixtures)

async function branchExists(repoDir: string, branch: string): Promise<boolean> {
  const result = await exec.run(["show-ref", "--verify", `refs/heads/${branch}`], { cwd: repoDir, timeoutMs: 30_000 })
  return result.code === 0
}

/** 오래 전에 실행 디렉터리가 삭제된 소유자 없는 작업 트리이다. */
async function addOrphanWorktree(item: Awaited<ReturnType<typeof fixture>>, epoch: number) {
  const head = await item.repo.head()
  if (head === null) throw new Error("expected a seeded head")
  const suffix = `${epoch}-run-gone`
  const dir = join(item.identity.paths.worktrees, suffix)
  const branch = `memory/reflection-${suffix}`
  await item.repo.worktreeAdd(dir, branch, head)
  return { dir, branch }
}

/** 정리 로직만 작업 트리를 건드릴 수 있도록 fixture 실행을 유지한다. */
async function keepRunAlive(item: Awaited<ReturnType<typeof fixture>>): Promise<void> {
  await writeRunJsonAtomic(join(item.runDir, "ledger.json"), {
    ...item.ledger,
    pid: 4242,
    processStart: "supervisor-start",
  })
}

describe("reflection reconciliation orphan sweep", () => {
  test("#given an aged orphan worktree beside a live run #when reconciliation finishes #then only the orphan is discarded", async () => {
    const item = await fixture()
    await keepRunAlive(item)
    const orphan = await addOrphanWorktree(item, Date.now() - HOUR_MS)
    const warnings: { readonly message: string; readonly details?: Record<string, unknown> }[] = []

    const results = await withinPhase("sweep-reconcile", () =>
      reconcileReflectionRuns({
        identity: item.identity,
        reservation: item.store,
        now: () => Date.now() + HOUR_MS,
        getPidLiveness: () => "alive",
        getProcessStartIdentity: async () => "supervisor-start",
        waitForOutcome: async () => "timeout",
        logger: {
          warn: (message, details) => {
            warnings.push({ message, ...(details === undefined ? {} : { details }) })
          },
        },
      }),
    )

    expect(results).toEqual([])
    expect(existsSync(orphan.dir)).toBe(false)
    expect(await branchExists(item.identity.paths.repo, orphan.branch)).toBe(false)
    expect(existsSync(item.worktree.dir)).toBe(true)
    expect(await branchExists(item.identity.paths.repo, item.worktree.branch)).toBe(true)
    expect(existsSync(join(item.runDir, "final.json"))).toBe(false)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.details).toMatchObject({ kind: "worktree", target: orphan.dir })
  }, 30_000)

  test("#given scheduler contention #when the pass defers #then no leftover is swept", async () => {
    const item = await fixture()
    const orphan = await addOrphanWorktree(item, Date.now() - HOUR_MS)

    const results = await withinPhase("deferred-sweep", () =>
      reconcileReflectionRuns({
        identity: item.identity,
        reservation: contendedReservation(reflectionSchedulerLockPath(item.identity.paths.locks), null),
        now: () => Date.now() + HOUR_MS,
        deferOnSchedulerContention: true,
      }),
    )

    expect(results).toEqual([])
    expect(existsSync(orphan.dir)).toBe(true)
    expect(await branchExists(item.identity.paths.repo, orphan.branch)).toBe(true)
  }, 30_000)
})

describe("retention tombstones (A09)", () => {
  test("#given a .prune- tombstone holding a dead run's ledger #when reconciliation runs #then the tombstone is neither reconciled nor counted live", async () => {
    const item = await fixture()
    await keepRunAlive(item)
    const tombstone = join(item.identity.paths.reflection, "runs", ".prune-run-gone-0f0f")
    await mkdir(tombstone, { recursive: true })
    await writeRunJsonAtomic(join(tombstone, "ledger.json"), {
      ...item.ledger,
      runId: "run-gone",
      pid: 5151,
      processStart: "gone-start",
    })

    const results = await withinPhase("tombstone-reconcile", () =>
      reconcileReflectionRuns({
        identity: item.identity,
        reservation: item.store,
        now: () => Date.now() + HOUR_MS,
        getPidLiveness: (pid) => (pid === 5151 ? "dead" : "alive"),
        getProcessStartIdentity: async () => "supervisor-start",
        waitForOutcome: async () => "timeout",
      }),
    )

    expect(results).toEqual([])
    for (const name of ["final.json", "abandoned.json", "quarantined.json", "terminal-claim.json"]) {
      expect(existsSync(join(tombstone, name))).toBe(false)
    }
  }, 30_000)
})
