// senpi omo-senpi `components/memory/worker/spawn-supervisor-exit.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { acquireLock, releaseLock } from "../../../src/memory/core/locks/acquire"
import { createLockRecord } from "../../../src/memory/core/locks/lock-record"
import { createNodeGitExec, GitMemoryRepo } from "../../../src/memory/core/git"
import { getPidLiveness } from "../../../src/memory/core/locks/process-identity"
import { receiptsLockPath } from "../../../src/memory/core/locks/domains"

import { probeUntil, readPidFileWhenWritten } from "./process-liveness.test-support"
import { runReflectionChild, SUPERVISOR_EXIT_PREFIX } from "../../../src/memory/worker/spawn-supervisor"
import { remainingTestTime } from "../facts/test-deadline.test-support"

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

describe("supervised child exit subscription", () => {
  test("#given a supervisor that exits while the launch receipt is still being written #when the parent completes #then the exit is reported", async () => {
    // 준비
    const runDir = await mkdtemp(join(tmpdir(), "supervisor-early-exit-"))
    roots.push(runDir)
    const payloadDir = join(runDir, "payload")
    const receiptsDir = join(runDir, "runtime")
    const receiptsLock = receiptsLockPath(join(receiptsDir, "locks"))
    await mkdir(payloadDir)
    await mkdir(join(receiptsDir, "locks"), { recursive: true })
    const exec = createNodeGitExec()
    // 실행 영수증을 쓸 때 이 잠금을 사용한다. 잠금을 쥐고 있으면 부모가 쓰기 중에 기다린다.
    const held = await createLockRecord("receipts")
    await acquireLock(receiptsLock, held)

    // 실행
    const run = runReflectionChild(
      {
        runId: "run-early-exit",
        kind: "reflection",
        trigger: "step-count",
        origin: "manual",
        attempt: 1,
        hardDeadlineAt: Date.now() - 20_000,
        category: "quick",
        conversationIds: ["conversation-a"],
        model: "fixture/model",
        command: process.execPath,
        args: [],
        cwd: runDir,
        env: {},
        detached: true,
        paths: {
          sessionDir: runDir,
          worktree: runDir,
          gitCommonDir: runDir,
          transcript: join(payloadDir, "transcript.jsonl"),
          persona: join(payloadDir, "persona.md"),
          prompt: join(payloadDir, "prompt.md"),
        },
        mergePolicy: "auto",
        worktree: {
          parent: new GitMemoryRepo({ dir: runDir, agentId: "agent-test", exec }),
          dir: runDir,
          branch: "reflection/run-early-exit",
          baseSha: "base-sha",
          gitFilePath: join(runDir, ".git"),
          gitFileSnapshot: "gitdir: original\n",
          commonConfigPath: join(runDir, "config"),
          commonConfigSnapshot: null,
          exec,
        },
      },
      {
        supervisorPath: join(import.meta.dir, "__fixtures__", "supervisor-exits-unpublished.ts"),
        receiptsDir,
      },
    )
    const settled = run.then(
      () => "resolved",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    )
    const supervisorPid = await readPidFileWhenWritten(join(runDir, "supervisor.pid"), remainingTestTime())
    const exited = await probeUntil(() => getPidLiveness(supervisorPid) === "dead", remainingTestTime())
    await releaseLock(receiptsLock, held)

    // 검사
    expect(exited).toBe(true)
    expect(await settled).toBe(`${SUPERVISOR_EXIT_PREFIX} 3`)
  })
})
