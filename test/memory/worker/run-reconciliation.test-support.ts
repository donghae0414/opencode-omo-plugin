// senpi omo-senpi `components/memory/worker/run-reconciliation.test-support.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mkdtempSync, readdirSync, realpathSync } from "node:fs"

import { GitMemoryRepo } from "../../../src/memory/core/git/repo"
import { LockContentionError } from "../../../src/memory/core/locks/acquire-core"
import { ReflectionReservationStore } from "../../../src/memory/core/reflection/reservation"
import { TranscriptJournal } from "../../../src/memory/core/journal/store"
import { buildIdentityPaths } from "../../../src/memory/core/identity/layout"
import { createReflectionWorktree } from "../../../src/memory/core/reflection/worktree"
import type { LockRecord } from "../../../src/memory/core/locks/lock-record"
import type { MemoryIdentity } from "../../../src/memory/core/identity/resolve"
import type { ReservedRun } from "../../../src/memory/core/reflection/machine"

import type { ReservationStatePort } from "../../../src/memory/worker/run-finalization"
import { writeRunJsonAtomic } from "../../../src/memory/worker/run-artifacts"
import { rmEfaultTolerant } from "../teardown.test-support"

const roots: string[] = []
export const PHASE_IDLE_MS = process.platform === "win32" ? 10_000 : 2_000
const GIT_PROCESS_ENDED = /"event":"(?:exit|atexit|signal)"/
/** trace2 세션 ID의 마지막 필드는 `P<16진수 PID>`이다. */
const TRACE_FILE_PID = /-P([0-9a-f]+)$/i
let gitTrace: { readonly dir: string; readonly previous: string | undefined; depth: number } | undefined

export async function cleanupReconciliationFixtures(): Promise<void> {
  await Promise.all(
    roots
      .splice(0)
      .map((root) => rmEfaultTolerant(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })),
  )
}

export async function reconciliationFixture(trigger: "step-count" | "dream" = "step-count") {
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), "reflection-reconcile-")))
  roots.push(root)
  const identity: MemoryIdentity = {
    id: "agent-test",
    safeSlug: "agent-test",
    paths: buildIdentityPaths(root, "agent-test"),
  }
  const repo = new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.id })
  await repo.init({ seedFiles: [{ relativePath: "system/base.md", content: "---\ndescription: Base\n---\nbase\n" }] })
  const journal = new TranscriptJournal({ journalDir: join(identity.paths.transcripts, "conversation-a") })
  await journal.reconcile([
    { kind: "user", messageId: "user-1", text: "remember" },
    { kind: "assistant", messageId: "assistant-1", textBlocks: ["noted"] },
  ])
  const store = new ReflectionReservationStore({
    identity,
    config: { stepCount: 1, onCompaction: true },
    getJournal: async () => journal,
    createRunId: () => "run-orphan",
    now: () => new Date("2026-08-10T00:00:00.000Z"),
    launcherIdentity: async () => ({
      pid: 111,
      hostname: "fixture-host",
      machineId: null,
      processStart: "launcher-start",
    }),
  })
  const snapshot = await journal.captureReflectionSnapshot()
  if (snapshot === null) throw new Error("expected snapshot")
  const reserved = await store.tryReserve({
    trigger,
    ...(trigger === "dream" ? { origin: "shutdown" as const } : {}),
    conversationIds: ["conversation-a"],
    snapshots: [{ conversationId: "conversation-a", snapshot }],
  })
  if (reserved.status === "parked") throw new Error("fixture reservation was parked")
  const worktree = await createReflectionWorktree(repo, reserved.run.runId, identity.paths.worktrees)
  const runDir = join(identity.paths.reflection, "runs", reserved.run.runId)
  await mkdir(runDir, { recursive: true, mode: 0o700 })
  await writeRunJsonAtomic(join(runDir, "prelaunch.json"), {
    version: 1,
    runId: reserved.run.runId,
    worktreeDir: worktree.dir,
    worktreeBranch: worktree.branch,
  })
  const ledger = {
    version: 1 as const,
    runId: reserved.run.runId,
    category: "quick",
    conversationIds: ["conversation-a"],
    kind: trigger === "dream" ? ("dream" as const) : ("reflection" as const),
    trigger,
    ...(trigger === "dream" ? { origin: "shutdown" as const } : {}),
    startedAt: "2026-08-10T00:00:00.000Z",
    hardDeadlineAt: 1_000,
    terminationGraceMs: 100,
    deadlineAt: 1_100,
    mergePolicy: "auto" as const,
    worktreeDir: worktree.dir,
    worktreeBranch: worktree.branch,
    baseSha: worktree.baseSha,
    gitFilePath: worktree.gitFilePath,
    gitFileSnapshot: worktree.gitFileSnapshot,
    commonConfigPath: worktree.commonConfigPath,
    commonConfigSnapshot: worktree.commonConfigSnapshot,
  }
  await writeRunJsonAtomic(join(runDir, "ledger.json"), ledger)
  return { identity, repo, journal, store, worktree, runDir, ledger }
}

/**
 * 픽스처의 실행 디렉터리에 선택한 종료 기록을 실제 스키마로 쓴다.
 * final.json만 ledger를 정산한다.
 * 실행 ID가 같은 현재 예약은 바꾸지 않는다.
 * finishedAt이 reservedAt보다 이르면 이전 실행이 예약을 가리는 #7912를 재현한다.
 */
export async function retireRunGeneration(
  item: Awaited<ReturnType<typeof reconciliationFixture>>,
  finishedAt: string,
  terminal: "final" | "abandoned" = "final",
): Promise<void> {
  await writeRunJsonAtomic(join(item.runDir, "ledger.json"), {
    ...item.ledger,
    startedAt: new Date(Date.parse(finishedAt) - 1_000).toISOString(),
    ...(terminal === "final"
      ? {
          finalizePhase: "settled",
          finalizeOutcome: "merged",
          finalizedAt: finishedAt,
        }
      : {}),
  })
  await writeRunJsonAtomic(join(item.runDir, `${terminal}.json`), {
    version: 1,
    runId: item.ledger.runId,
    ...(terminal === "final"
      ? { outcome: "merged", finishedAt }
      : { outcome: "abandoned_unknown", abandonedAt: finishedAt }),
  })
}

/** 회수한 예약 다음에 처리할 요청을 대기열에 넣는다. */
export async function queuePendingReservation(item: Awaited<ReturnType<typeof reconciliationFixture>>): Promise<void> {
  const pending: ReservedRun = {
    runId: "run-pending",
    request: { trigger: "manual", conversationIds: ["conversation-a"], snapshots: [] },
  }
  await writeFile(join(item.identity.paths.reflection, "pending.json"), `${JSON.stringify(pending, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  })
}

export async function commitOrphanWorktree(item: Awaited<ReturnType<typeof reconciliationFixture>>): Promise<void> {
  await mkdir(join(item.worktree.dir, "system"), { recursive: true })
  await writeFile(join(item.worktree.dir, "system", "orphan.md"), "---\ndescription: Orphan\n---\nrecovered\n")
  await item.worktree.exec.run(["add", "system/orphan.md"], { cwd: item.worktree.dir, timeoutMs: 30_000 })
  await item.worktree.exec.run(["commit", "-m", "reflection orphan"], { cwd: item.worktree.dir, timeoutMs: 30_000 })
}

/**
 * 진행이 멈춘 단계만 실패시킨다. 느리지만 진행 중인 단계는 기다린다(#11984).
 *
 * 진행 중인 Git 작업은 trace2의 시작과 종료 이벤트로 검사한다.
 * GIT_TRACE2_EVENT 디렉터리에 프로세스마다 파일을 하나 쓴다.
 * 실행 중인 Git 작업과 새 Git 작업이 모두 없을 때만 유휴 시간을 센다.
 * 느린 호스트의 정상 Git 작업에는 제한을 적용하지 않는다.
 * 진행 없는 대기는 단계 이름과 함께 실패한다.
 *
 * operation을 호출하기 전에 trace를 연다.
 * operation 안이나 이 함수에서 돌아온 직후 시작한 Git 작업을 추적한다.
 * 이 함수를 호출하기 전에 시작한 작업은 추적하지 않는다.
 */
export async function withinPhase<T>(phase: string, operation: () => Promise<T>): Promise<T> {
  const startedAt = performance.now()
  const traceDir = openGitTrace()
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    let seen = readdirSync(traceDir).length
    const stalled = new Promise<never>((_, reject) => {
      const check = async (): Promise<void> => {
        const activity = await gitActivity(traceDir)
        if (settled) return
        if (activity.running > 0 || activity.started !== seen) {
          seen = activity.started
          schedule()
          return
        }
        reject(
          new Error(
            `${phase} stalled: no git progress for ${PHASE_IDLE_MS} ms (${Math.round(performance.now() - startedAt)} ms elapsed)`,
          ),
        )
      }
      // trace 확인 오류는 단계 실패로 처리한다. 프로세스를 종료시키지 않는다.
      const schedule = (): void => {
        timer = setTimeout(() => {
          check().catch((error: unknown) => {
            if (!settled) reject(error)
          })
        }, PHASE_IDLE_MS)
      }
      schedule()
    })
    return await Promise.race([operation(), stalled])
  } finally {
    settled = true
    if (timer !== undefined) clearTimeout(timer)
    closeGitTrace()
  }
}

/** 중첩 단계가 trace 디렉터리를 공유하므로 바깥 단계도 내부 Git 작업을 볼 수 있다. */
function openGitTrace(): string {
  if (gitTrace === undefined) {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "reflection-reconcile-trace-")))
    roots.push(dir)
    gitTrace = { dir, previous: process.env.GIT_TRACE2_EVENT, depth: 0 }
    process.env.GIT_TRACE2_EVENT = dir
  }
  gitTrace.depth += 1
  return gitTrace.dir
}

function closeGitTrace(): void {
  if (gitTrace === undefined) return
  gitTrace.depth -= 1
  if (gitTrace.depth > 0) return
  if (gitTrace.previous === undefined) delete process.env.GIT_TRACE2_EVENT
  else process.env.GIT_TRACE2_EVENT = gitTrace.previous
  gitTrace = undefined
}

/**
 * Git은 최초 trace 이벤트부터 종료 이벤트나 프로세스 종료까지 실행 중이다.
 * SIGKILL로 종료 이벤트가 없으면 trace 파일 이름의 PID를 확인한다.
 * 자식을 기다리는 Git은 기록을 쓰지 않을 수 있으므로 마지막 파일 수정 시각으로 판단하지 않는다.
 */
async function gitActivity(dir: string): Promise<{ readonly started: number; readonly running: number }> {
  const names = await readdir(dir)
  const events = await Promise.all(names.map(async (name) => ({ name, text: await readFile(join(dir, name), "utf8") })))
  const running = events.filter(({ name, text }) => !GIT_PROCESS_ENDED.test(text) && gitProcessAlive(name))
  return { started: names.length, running: running.length }
}

function gitProcessAlive(traceFile: string): boolean {
  const hex = TRACE_FILE_PID.exec(traceFile)?.[1]
  if (hex === undefined) return true
  try {
    process.kill(Number.parseInt(hex, 16), 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

export function contendedReservation(lockPath: string, owner: LockRecord | null): ReservationStatePort {
  return {
    readState: async (options?: { readonly waitTimeoutMs?: number }) => {
      if (options?.waitTimeoutMs !== 0) {
        throw new Error("scheduler contention must use an immediate lock attempt")
      }
      throw new LockContentionError(lockPath, owner)
    },
    complete: async () => {
      throw new Error("reservation mutated during scheduler contention")
    },
  }
}
