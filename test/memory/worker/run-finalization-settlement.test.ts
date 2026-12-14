// senpi omo-senpi `components/memory/worker/run-finalization-settlement.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "../../../src/memory/core/identity/layout"
import type { MemoryIdentity } from "../../../src/memory/core/identity/resolve"
import type { ReservedRun } from "../../../src/memory/core/reflection/machine"

import { writeRunJsonAtomic } from "../../../src/memory/worker/run-artifacts"
import { settleReservationRun } from "../../../src/memory/worker/run-finalization-settlement"
import type { ReservationRunLedger } from "../../../src/memory/worker/reservation-run-ledger"

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

function ledger(): ReservationRunLedger {
  return {
    version: 1,
    runId: "run-1",
    category: "deep",
    conversationIds: ["conversation-a"],
    kind: "reflection",
    trigger: "step-count",
    startedAt: "2026-08-11T10:00:00.000Z",
    hardDeadlineAt: 1,
    terminationGraceMs: 1,
    deadlineAt: 2,
    mergePolicy: "auto",
    worktreeDir: "/tmp/worktree",
    worktreeBranch: "memory/reflection-run-1",
    baseSha: "base",
    gitFilePath: "/tmp/worktree/.git",
    gitFileSnapshot: "gitdir: x\n",
    commonConfigPath: "/tmp/config",
    commonConfigSnapshot: null,
  }
}

describe("run finalization settlement", () => {
  test("#given settlement already cleared the active run #when retried #then completion and final are repaired without completing twice", async () => {
    const root = await mkdtemp(join(tmpdir(), "run-finalization-settlement-"))
    roots.push(root)
    const identity: MemoryIdentity = {
      id: "agent-test",
      safeSlug: "agent-test",
      paths: buildIdentityPaths(root, "agent-test"),
    }
    const runDir = join(identity.paths.reflection, "runs", "run-1")
    await mkdir(runDir, { recursive: true })
    await writeRunJsonAtomic(join(runDir, "ledger.json"), ledger())
    let completeCalls = 0
    const reservation = {
      readState: async () => ({}),
      complete: async (_runId: string, _outcome: string) => {
        completeCalls += 1
        throw new Error("must not complete an inactive run")
      },
    }

    const result = await settleReservationRun(
      {
        identity,
        reservation,
        now: () => Date.parse("2026-08-11T10:01:00.000Z"),
      },
      runDir,
      ledger(),
      { outcome: "merged" },
    )

    expect(result.outcome).toBe("merged")
    expect(completeCalls).toBe(0)
    expect(JSON.parse(await readFile(join(runDir, "final.json"), "utf8"))).toMatchObject({
      runId: "run-1",
      outcome: "merged",
    })
    expect(
      JSON.parse(await readFile(join(identity.paths.reflection, "completions", "run-1.json"), "utf8")),
    ).toMatchObject({
      category: "deep",
      conversationIds: ["conversation-a"],
      outcome: "merged",
    })
  })

  test("#given a durable completion that no longer rebuilds byte-identically #when the run dir is settled #then the durable record is adopted and the dir turns terminal (#8437)", async () => {
    // 재생성 결과의 실행 관련 필드가 기존 완료 기록과 다르다.
    const root = await mkdtemp(join(tmpdir(), "run-finalization-settlement-"))
    roots.push(root)
    const identity: MemoryIdentity = {
      id: "agent-test",
      safeSlug: "agent-test",
      paths: buildIdentityPaths(root, "agent-test"),
    }
    const runDir = join(identity.paths.reflection, "runs", "run-1")
    await mkdir(runDir, { recursive: true })
    await writeRunJsonAtomic(join(runDir, "ledger.json"), ledger())
    const completionsDir = join(identity.paths.reflection, "completions")
    await mkdir(completionsDir, { recursive: true })
    await writeRunJsonAtomic(join(completionsDir, "run-1.json"), {
      schemaVersion: 1,
      runId: "run-1",
      identity: "agent-test",
      category: "deep",
      conversationIds: ["conversation-a"],
      trigger: "step-count",
      outcome: "failed",
      reason: "child_exit",
      startedAt: "2026-08-11T10:00:00.000Z",
      finishedAt: "2026-08-11T10:00:30.000Z",
      durationMs: 30_000,
      consecutiveFailures: 3,
      delivery: { status: "consumed" },
    })
    const reservation = {
      readState: async () => ({}),
      complete: async () => {
        throw new Error("must not complete")
      },
    }
    const context = { identity, reservation, now: () => Date.parse("2026-08-11T12:00:00.000Z") }

    // 두 번 시작할 때처럼 정산을 두 번 실행한다.
    const first = await settleReservationRun(context, runDir, ledger(), { outcome: "failed", reason: "child_exit" })
    const second = await settleReservationRun(context, runDir, ledger(), { outcome: "failed", reason: "child_exit" })

    // 이미 저장된 기록을 유지하고 final.json을 쓴다. 재시도는 예외를 내지 않는다.
    expect(first.completion).toMatchObject({ finishedAt: "2026-08-11T10:00:30.000Z", consecutiveFailures: 3 })
    expect(second.completion).toEqual(first.completion)
    expect(JSON.parse(await readFile(join(runDir, "final.json"), "utf8"))).toMatchObject({
      runId: "run-1",
      outcome: "failed",
    })
    expect(JSON.parse(await readFile(join(completionsDir, "run-1.json"), "utf8"))).toMatchObject({
      consecutiveFailures: 3,
    })
  })

  test("#given an active run #when settlement is retried after completion #then complete is called exactly once", async () => {
    const root = await mkdtemp(join(tmpdir(), "run-finalization-settlement-"))
    roots.push(root)
    const identity: MemoryIdentity = {
      id: "agent-test",
      safeSlug: "agent-test",
      paths: buildIdentityPaths(root, "agent-test"),
    }
    const runDir = join(identity.paths.reflection, "runs", "run-1")
    await mkdir(runDir, { recursive: true })
    await writeRunJsonAtomic(join(runDir, "ledger.json"), ledger())
    let active: ReservedRun | undefined = {
      runId: "run-1",
      request: {
        trigger: "step-count",
        conversationIds: ["conversation-a"],
        snapshots: [],
      },
    }
    let completeCalls = 0
    const reservation = {
      readState: async () => ({ ...(active === undefined ? {} : { active }) }),
      complete: async () => {
        completeCalls += 1
        active = undefined
        return { outcome: "merged" as const }
      },
    }
    const context = {
      identity,
      reservation,
      now: () => Date.parse("2026-08-11T10:01:00.000Z"),
    }

    await settleReservationRun(context, runDir, ledger(), { outcome: "merged" })
    await settleReservationRun(context, runDir, ledger(), { outcome: "merged" })

    expect(completeCalls).toBe(1)
  })

  test("#given a legacy ledger without category after settlement #when completion identity cannot be reconstructed #then no falsified record is published", async () => {
    const root = await mkdtemp(join(tmpdir(), "run-finalization-settlement-"))
    roots.push(root)
    const identity: MemoryIdentity = {
      id: "agent-test",
      safeSlug: "agent-test",
      paths: buildIdentityPaths(root, "agent-test"),
    }
    const runDir = join(identity.paths.reflection, "runs", "run-1")
    await mkdir(runDir, { recursive: true })
    const legacy = { ...ledger(), category: undefined, conversationIds: undefined }
    await writeRunJsonAtomic(join(runDir, "ledger.json"), legacy)

    const settlement = settleReservationRun(
      {
        identity,
        reservation: {
          readState: async () => ({}),
          complete: async () => {
            throw new Error("inactive")
          },
        },
        now: () => Date.parse("2026-08-11T10:01:00.000Z"),
      },
      runDir,
      legacy,
      { outcome: "merged" },
    )

    await expect(settlement).rejects.toThrow("completion identity")
    expect(Bun.file(join(identity.paths.reflection, "completions", "run-1.json")).size).toBe(0)
    expect(Bun.file(join(runDir, "final.json")).size).toBe(0)
  })
})
