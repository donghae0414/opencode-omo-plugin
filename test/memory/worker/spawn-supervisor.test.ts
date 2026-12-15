// senpi omo-senpi `components/memory/worker/spawn-supervisor.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
// allow: SIZE_OK — 상위 테스트의 독립된 시나리오와 동기화 도우미를 같은 파일에 둔다.
import { afterEach, describe, expect, onTestFinished, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createNodeGitExec, GitMemoryRepo } from "../../../src/memory/core/git"

import { runReflectionChild } from "../../../src/memory/worker/spawn-supervisor"
import { waitForRunSentinel } from "../../../src/memory/worker/run-sentinel"
import { remainingTestTime, useTestTimeout } from "../facts/test-deadline.test-support"
import { restoreEnvironment } from "./environment-integrity.test-support"

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

describe("supervised child outcome authority", () => {
  test.each([undefined, "drain-request.json", "host-drain-request.json", "stop-intent.json"])(
    "#given a supervisor launch and optional host stop marker %s #when spawn preparation completes #then stopping generations do not spawn",
    async (marker) => {
      // 준비
      const runDir = await mkdtemp(join(tmpdir(), "supervisor-outcome-authority-"))
      roots.push(runDir)
      const payloadDir = join(runDir, "payload")
      await mkdir(payloadDir)
      const exec = createNodeGitExec()
      const daemonDir = join(runDir, "daemon")
      const generation = join(daemonDir, "generations", "host-generation")
      await mkdir(generation, { recursive: true })
      const originalEnv = { ...process.env }
      onTestFinished(() => restoreEnvironment(originalEnv))
      process.env.SENPI_RPC_HOST_DAEMON_DIR = daemonDir
      process.env.SENPI_RPC_HOST_INSTANCE_ID = "host-generation"

      // 실행
      const result = runReflectionChild(
        {
          runId: "run-1",
          kind: "reflection",
          trigger: "step-count",
          origin: "manual",
          attempt: 1,
          hardDeadlineAt: Date.now() + 10_000,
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
            branch: "reflection/run-1",
            baseSha: "base-sha",
            gitFilePath: join(runDir, ".git"),
            gitFileSnapshot: "gitdir: original\n",
            commonConfigPath: join(runDir, "config"),
            commonConfigSnapshot: null,
            exec,
          },
        },
        {
          supervisorPath: join(import.meta.dir, "__fixtures__", "supervisor-outcome-then-fail.ts"),
          sandbox: async (args) => {
            if (marker !== undefined) {
              await writeFile(
                join(generation, marker),
                JSON.stringify({
                  sender: { pid: process.pid, kind: "stop" },
                  reason: "test-teardown",
                  nonce: "test-request",
                  at: new Date().toISOString(),
                  targetPid: process.pid,
                  signal: "SIGTERM",
                }),
              )
            }
            return { ...args, env: {} }
          },
        },
      )

      // 검사
      if (marker === undefined) {
        await expect(result).resolves.toMatchObject({ code: null, signal: "SIGTERM", timedOut: true })
      } else {
        await expect(result).rejects.toThrow("memory reflection launch refused: RPC host is stopping")
        expect(existsSync(join(runDir, "outcome.json"))).toBe(false)
      }
    },
    30_000,
  )

  test("#given an outcome before launch cleanup and a supervisor failure #when the parent completes #then the incomplete outcome is rejected", async () => {
    // 준비
    const runDir = await mkdtemp(join(tmpdir(), "supervisor-incomplete-outcome-"))
    roots.push(runDir)
    const payloadDir = join(runDir, "payload")
    await mkdir(payloadDir)
    const exec = createNodeGitExec()

    // 실행
    const run = runReflectionChild(
      {
        runId: "run-incomplete",
        kind: "reflection",
        trigger: "step-count",
        origin: "manual",
        attempt: 1,
        hardDeadlineAt: Date.now() + 10_000,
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
          branch: "reflection/run-incomplete",
          baseSha: "base-sha",
          gitFilePath: join(runDir, ".git"),
          gitFileSnapshot: "gitdir: original\n",
          commonConfigPath: join(runDir, "config"),
          commonConfigSnapshot: null,
          exec,
        },
      },
      {
        supervisorPath: join(import.meta.dir, "__fixtures__", "supervisor-incomplete-outcome-then-fail.ts"),
      },
    )

    // 검사
    await expect(run).rejects.toThrow("memory run supervisor exited with 1")
  }, 30_000)

  test("#given a matching durable outcome while the supervisor stays alive #when the parent completes #then the outcome wins without waiting for close", async () => {
    useTestTimeout(5_000)
    // 준비
    const runDir = await mkdtemp(join(tmpdir(), "supervisor-outcome-linger-"))
    roots.push(runDir)
    const payloadDir = join(runDir, "payload")
    await mkdir(payloadDir)
    const exec = createNodeGitExec()

    // 실행
    const result = await runReflectionChild(
      {
        runId: "run-linger",
        kind: "reflection",
        trigger: "step-count",
        origin: "manual",
        attempt: 1,
        hardDeadlineAt: Date.now() + 10_000,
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
          branch: "reflection/run-linger",
          baseSha: "base-sha",
          gitFilePath: join(runDir, ".git"),
          gitFileSnapshot: "gitdir: original\n",
          commonConfigPath: join(runDir, "config"),
          commonConfigSnapshot: null,
          exec,
        },
      },
      {
        supervisorPath: join(import.meta.dir, "__fixtures__", "supervisor-outcome-then-linger.ts"),
      },
    )
    await writeFile(join(runDir, "release"), "")
    expect(await waitForRunSentinel(join(runDir, "released.json"), Date.now() + remainingTestTime(), Date.now)).toBe(
      "present",
    )

    // 검사
    expect(result).toMatchObject({ code: 0, signal: null, timedOut: false })
  }, 5_000)

  test("#given a supervisor that never publishes #when the parent deadline expires #then publication timeout is reported", async () => {
    // 준비
    const runDir = await mkdtemp(join(tmpdir(), "supervisor-no-outcome-"))
    roots.push(runDir)
    const payloadDir = join(runDir, "payload")
    await mkdir(payloadDir)
    const exec = createNodeGitExec()

    // 실행
    const run = runReflectionChild(
      {
        runId: "run-no-outcome",
        kind: "reflection",
        trigger: "step-count",
        origin: "manual",
        attempt: 1,
        // 기본 종료 유예 5초와 부모의 게시 여유 5초가 모두 지났다. supervisor가 실행을 허용할 때 기한이 이미 지났다. 허용 전 원장은 기한 없이 대기한다. 여유 계산은 ledger-deadline-reader.test.ts에서 검사한다.
        hardDeadlineAt: Date.now() - 10_000,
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
          branch: "reflection/run-no-outcome",
          baseSha: "base-sha",
          gitFilePath: join(runDir, ".git"),
          gitFileSnapshot: "gitdir: original\n",
          commonConfigPath: join(runDir, "config"),
          commonConfigSnapshot: null,
          exec,
        },
      },
      {
        supervisorPath: join(import.meta.dir, "__fixtures__", "supervisor-never-publishes.ts"),
      },
    )

    // 검사
    try {
      await expect(run).rejects.toThrow("memory run supervisor did not publish an outcome before its deadline")
    } finally {
      await writeFile(join(runDir, "release"), "")
      expect(await waitForRunSentinel(join(runDir, "released.json"), Date.now() + 5_000, Date.now)).toBe("present")
    }
  }, 30_000)
})
