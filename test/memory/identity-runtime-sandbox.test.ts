// senpi omo-senpi `components/memory/identity-runtime.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// omo 원본 2253abb938의 지연 sandbox 공유 fixture와 복구·이유 변경 로그 테스트(#12806)를 더했다.
// 바꾼 점: 원본 identity-runtime.test.ts의 sandbox 저하 검사를 분리했다. 테스트가 실제 XDG 상태 디렉터리를 사용하지 않는다.
import { afterEach, describe, expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "../../src/memory/core/identity/layout.ts"

import { identityContext } from "../../src/memory/context.ts"
import { createIdentityRuntime } from "../../src/memory/identity-runtime.ts"
import type { ReflectionSpawnArgs } from "../../src/memory/worker/index.ts"
import { memoryConfig } from "../../src/memory/worker/config.ts"
import { readSettings } from "../../src/options.ts"

function loadConfig() {
  return memoryConfig(readSettings(undefined, (problem) => { throw new Error(problem) }))
}

function componentContext() {
  const logs: Array<{ readonly level: string; readonly message: string; readonly details?: unknown }> = []
  return { logs, logger: {
    info: (message: string, details?: unknown) => void logs.push({ level: "info", message, details }),
    warn: (message: string, details?: unknown) => void logs.push({ level: "warn", message, details }),
    error: (message: string, details?: unknown) => void logs.push({ level: "error", message, details }),
  } }
}

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

describe("memory identity runtime sandbox degradation", () => {
  test.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
    "#given an unresolved reflection child command #when the real lazy sandbox is constructed #then the unsandboxed escape reaches the injected logger",
    async () => {
      // 준비
      const root = await mkdtemp(join(tmpdir(), "omo-memory-identity-runtime-"))
      roots.push(root)
      const paths = buildIdentityPaths(root, "agent-test")
      await Promise.all(
        [paths.repo, paths.transcripts, paths.reflection, paths.reflectionSessions, paths.worktrees].map((path) =>
          mkdir(path, { recursive: true }),
        ),
      )
      const binDir = join(root, "bin")
      await mkdir(binDir)
      const sandboxExecutable = join(binDir, process.platform === "darwin" ? "sandbox-exec" : "bwrap")
      await writeFile(sandboxExecutable, "#!/bin/sh\nexit 0\n")
      await chmod(sandboxExecutable, 0o755)
      const identity = identityContext({
        identity: "agent-test",
        paths,
        durableRoot: paths.root,
      })
      const ctx = componentContext()
      const previousPath = process.env.PATH
      process.env.PATH = `${binDir}${process.platform === "win32" ? ";" : ":"}${previousPath ?? ""}`

      try {
        const runtime = createIdentityRuntime(identity, {
          loadConfig,
          cwd: () => root,
          resolveModelRegistry: async () => undefined,
          logger: ctx.logger,
          resolveAgentDirs: () => [],
        })
        const sandbox = runtime.runner["options"].sandbox
        if (sandbox === undefined) throw new Error("missing sandbox transform")
        const spawnArgs: ReflectionSpawnArgs = {
          runId: "reflection-run-visible",
          attempt: 1,
          hardDeadlineAt: Date.now() + 10_000,
          category: "quick",
          conversationIds: ["conversation-a"],
          model: "fixture/model",
          command: "missing-senpi",
          args: [],
          cwd: paths.worktrees,
          env: { PATH: "" },
          detached: true,
          paths: {
            sessionDir: paths.reflectionSessions,
            worktree: paths.worktrees,
            gitCommonDir: paths.repo,
            transcript: join(paths.transcripts, "transcript.json"),
            persona: join(paths.reflectionSessions, "persona.md"),
            prompt: join(paths.reflectionSessions, "prompt.md"),
          },
        }

        // 실행
        await sandbox(spawnArgs)

        // 확인
        expect(ctx.logs).toContainEqual({
          level: "warn",
          message: "memory reflection sandbox degraded",
          details: {
            identity: "agent-test",
            runId: "reflection-run-visible",
            warning:
              'reflection sandbox unavailable: inner command "missing-senpi" is not absolute and could not be resolved; running unsandboxed',
          },
        })
      } finally {
        if (previousPath === undefined) delete process.env.PATH
        else process.env.PATH = previousPath
      }
    },
    30_000,
  )

  // Linux의 지연 bwrap 검사를 실제 runtime으로 실행한다. PATH의 가짜 `bwrap`은 `smoke`가 정한 대로 smoke에 답한다.
  // 가짜는 fixture root를 받으므로 자기 실행 횟수를 셀 수 있다. reflection spawn `spawns`개가 지연 sandbox를 차례로 지난다.
  // 각 spawn의 명령과 sandbox 상태 로그 줄을 돌려준다.
  async function deferredSandboxRuns(prefix: string, smoke: (root: string) => string, spawns: number) {
    const root = await mkdtemp(join(tmpdir(), prefix))
    roots.push(root)
    const paths = buildIdentityPaths(root, "agent-test")
    await Promise.all(
      [paths.repo, paths.transcripts, paths.reflection, paths.reflectionSessions, paths.worktrees].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    )
    const binDir = join(root, "bin")
    await mkdir(binDir)
    const bwrap = join(binDir, "bwrap")
    await writeFile(bwrap, `#!/bin/sh\n${smoke(root)}`)
    await chmod(bwrap, 0o755)
    const innerCommand = join(binDir, "senpi-fake")
    await writeFile(innerCommand, "#!/bin/sh\nexit 0\n")
    await chmod(innerCommand, 0o755)
    const identity = identityContext({
      identity: "agent-test",
      paths,
      durableRoot: paths.root,
    })
    const ctx = componentContext()
    const previousPath = process.env.PATH
    process.env.PATH = `${binDir}:${previousPath ?? ""}`

    try {
      const runtime = createIdentityRuntime(identity, {
        loadConfig,
        cwd: () => root,
        resolveModelRegistry: async () => undefined,
        logger: ctx.logger,
        resolveAgentDirs: () => [],
      })
      const sandbox = runtime.runner["options"].sandbox
      if (sandbox === undefined) throw new Error("missing sandbox transform")
      const spawnArgs = (runId: string): ReflectionSpawnArgs => ({
        runId,
        attempt: 1,
        hardDeadlineAt: Date.now() + 10_000,
        category: "quick",
        conversationIds: ["conversation-a"],
        model: "fixture/model",
        command: innerCommand,
        args: [],
        cwd: paths.worktrees,
        env: { PATH: binDir },
        detached: true,
        paths: {
          sessionDir: paths.reflectionSessions,
          worktree: paths.worktrees,
          gitCommonDir: paths.repo,
          transcript: join(paths.transcripts, "transcript.json"),
          persona: join(paths.reflectionSessions, "persona.md"),
          prompt: join(paths.reflectionSessions, "prompt.md"),
        },
      })
      const commands: string[] = []
      for (let run = 1; run <= spawns; run += 1)
        commands.push((await sandbox(spawnArgs(`reflection-run-${run}`))).command)
      const transitions = ctx.logs.filter(
        (entry) =>
          entry.message === "memory reflection sandbox degraded" ||
          entry.message === "memory reflection sandbox restored",
      )
      return { commands, transitions, bwrap, innerCommand }
    } finally {
      if (previousPath === undefined) delete process.env.PATH
      else process.env.PATH = previousPath
    }
  }
  const runIdOf = (entry: { readonly details?: unknown }): string | undefined =>
    (entry.details as { readonly runId?: string } | undefined)?.runId
  // 검사가 저장하지 않는 판정은 3초 smoke 시간 초과 하나뿐이다. 그래서 시간을 넘긴 smoke 다음 spawn에서 검사를 새로 한다.
  // 표시 파일이 있으면 가짜는 첫 smoke에만 다르게 답한다.
  const firstSmokeTimesOut = (root: string, then: string) =>
    `if [ ! -e '${join(root, "first-smoke-ran")}' ]; then : > '${join(root, "first-smoke-ran")}'; exec sleep 10; fi\n${then}`

  test.skipIf(process.platform !== "linux")(
    "#given auto policy and a bwrap whose smoke is denied at spawn time #when three reflection spawns run #then each runs unsandboxed and the degradation is logged once",
    async () => {
      // 준비, 실행
      const { commands, transitions, innerCommand } = await deferredSandboxRuns(
        "omo-memory-identity-runtime-deferred-",
        () => "echo 'bwrap: setting up uid map: Permission denied' >&2\nexit 1\n",
        3,
      )

      // 확인
      expect(commands).toEqual([innerCommand, innerCommand, innerCommand])
      expect(transitions).toHaveLength(1)
      expect(transitions[0]).toMatchObject({
        level: "warn",
        message: "memory reflection sandbox degraded",
        details: { identity: "agent-test", runId: "reflection-run-1" },
      })
      expect(JSON.stringify(transitions[0]?.details)).toContain("setting up uid map: Permission denied")
    },
    30_000,
  )

  test.skipIf(process.platform !== "linux")(
    "#given auto policy and a bwrap whose first smoke times out and later smokes pass #when three reflection spawns run #then the first runs unsandboxed, the second restores the sandbox, and each transition is logged once",
    async () => {
      // 준비, 실행
      const { commands, transitions, bwrap, innerCommand } = await deferredSandboxRuns(
        "omo-memory-identity-runtime-recovered-",
        (root) => firstSmokeTimesOut(root, "exit 0\n"),
        3,
      )

      // 확인
      expect(commands).toEqual([innerCommand, bwrap, bwrap])
      expect(transitions.map((entry) => [entry.message, runIdOf(entry)])).toEqual([
        ["memory reflection sandbox degraded", "reflection-run-1"],
        ["memory reflection sandbox restored", "reflection-run-2"],
      ])
      expect(transitions[0]?.level).toBe("warn")
      expect(transitions[1]?.level).toBe("info")
      expect(JSON.stringify(transitions[0]?.details)).toContain("smoke test timed out")
    },
    30_000,
  )

  test.skipIf(process.platform !== "linux")(
    "#given auto policy and a bwrap whose first smoke times out and later smokes are denied #when three reflection spawns run #then each new reason logs its own degraded warning and a repeat logs nothing",
    async () => {
      // 준비, 실행: run 1은 시간 초과로, run 2는 (이제 저장된) 거부로, run 3은 같은 거부로 저하된다.
      const { commands, transitions, innerCommand } = await deferredSandboxRuns(
        "omo-memory-identity-runtime-reasons-",
        (root) => firstSmokeTimesOut(root, "echo 'bwrap: setting up uid map: Permission denied' >&2\nexit 1\n"),
        3,
      )

      // 확인
      expect(commands).toEqual([innerCommand, innerCommand, innerCommand])
      expect(transitions.map((entry) => [entry.message, runIdOf(entry)])).toEqual([
        ["memory reflection sandbox degraded", "reflection-run-1"],
        ["memory reflection sandbox degraded", "reflection-run-2"],
      ])
      expect(JSON.stringify(transitions[0]?.details)).toContain("smoke test timed out")
      expect(JSON.stringify(transitions[1]?.details)).toContain("setting up uid map: Permission denied")
    },
    30_000,
  )
})
