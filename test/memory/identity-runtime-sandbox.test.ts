// senpi omo-senpi `components/memory/identity-runtime.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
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

  test.skipIf(process.platform !== "linux")(
    "#given auto policy and a bwrap whose smoke is denied at spawn time #when three reflection spawns run #then each runs unsandboxed and the degradation is logged once",
    async () => {
      // 준비
      const root = await mkdtemp(join(tmpdir(), "omo-memory-identity-runtime-deferred-"))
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
      await writeFile(bwrap, "#!/bin/sh\necho 'bwrap: setting up uid map: Permission denied' >&2\nexit 1\n")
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

        // 실행
        const transformed = [
          await sandbox(spawnArgs("reflection-run-1")),
          await sandbox(spawnArgs("reflection-run-2")),
          await sandbox(spawnArgs("reflection-run-3")),
        ]

        // 확인
        expect(transformed.map((args) => args.command)).toEqual([innerCommand, innerCommand, innerCommand])
        const degraded = ctx.logs.filter((entry) => entry.message === "memory reflection sandbox degraded")
        expect(degraded).toHaveLength(1)
        expect(degraded[0]).toMatchObject({
          level: "warn",
          details: { identity: "agent-test", runId: "reflection-run-1" },
        })
        expect(JSON.stringify(degraded[0]?.details)).toContain("setting up uid map: Permission denied")
      } finally {
        if (previousPath === undefined) delete process.env.PATH
        else process.env.PATH = previousPath
      }
    },
    30_000,
  )
})
