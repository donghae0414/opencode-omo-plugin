// senpi omo-senpi `components/memory/identity-runtime.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 원본 identity-runtime.test.ts의 누락 디렉터리 검사 세 개를 분리했다.
import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, statSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "../../src/memory/core/identity/layout.ts"

import { identityContext } from "../../src/memory/context.ts"
import { createIdentityRuntime } from "../../src/memory/identity-runtime.ts"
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

describe("memory identity runtime backfills runtime dirs of existing identities (#7012)", () => {
  // 이전 레이아웃의 누락 디렉터리는 자식 프로세스를 시작하기 전에 만든다.
  test("#given an identity that predates the layout #when a reserved reflection run launches #then every missing runtime dir exists before the runner builds the sandbox", async () => {
    // 준비
    const root = await mkdtemp(join(tmpdir(), "omo-memory-identity-runtime-predates-layout-"))
    roots.push(root)
    const paths = buildIdentityPaths(root, "agent-old")
    await mkdir(paths.transcripts, { recursive: true })
    await mkdir(paths.locks, { recursive: true })
    await mkdir(paths.reflection, { recursive: true })
    expect(existsSync(paths.reflectionSessions)).toBe(false)
    expect(existsSync(paths.viewers)).toBe(false)
    expect(existsSync(paths.pushQueue)).toBe(false)
    const identity = identityContext({
      identity: "agent-old",
      paths,
        durableRoot: paths.root,
    })
    const ctx = componentContext()
    const runtime = createIdentityRuntime(identity, {
      loadConfig,
      cwd: () => root,
      resolveModelRegistry: async () => undefined,
      logger: ctx.logger,
    })
    const reserved = await runtime.store.tryReserve({
      trigger: "manual",
      conversationIds: ["conversation-a"],
      snapshots: [],
    })
    if (reserved.status !== "active") throw new Error("expected an active manual reservation")

    // 실행
    await runtime.launch(reserved.run)

    // 확인
    expect(existsSync(paths.reflectionSessions)).toBe(true)
    expect(existsSync(paths.viewers)).toBe(true)
    expect(existsSync(paths.pushQueue)).toBe(true)
  }, 30_000)

  test("#given the backfill failed once #when the blocker is gone and a later run launches #then the backfill is retried instead of the failure being cached", async () => {
    // 준비
    const root = await mkdtemp(join(tmpdir(), "omo-memory-identity-runtime-backfill-retry-"))
    roots.push(root)
    const paths = buildIdentityPaths(root, "agent-retry")
    await mkdir(join(paths.reflectionSessions, ".."), { recursive: true })
    await writeFile(paths.reflectionSessions, "not a directory")
    const identity = identityContext({
      identity: "agent-retry",
      paths,
        durableRoot: paths.root,
    })
    const ctx = componentContext()
    const runtime = createIdentityRuntime(identity, {
      loadConfig,
      cwd: () => root,
      resolveModelRegistry: async () => undefined,
      logger: ctx.logger,
    })
    const first = await runtime.store.tryReserve({
      trigger: "manual",
      conversationIds: ["conversation-a"],
      snapshots: [],
    })
    if (first.status !== "active") throw new Error("expected an active manual reservation")
    await runtime.launch(first.run)
    const warning = ctx.logs.find(
      (log) => log.level === "warn" && log.message.includes("could not create its runtime directories"),
    )
    expect(warning?.message).toContain("retries on the next run")
    expect(existsSync(paths.viewers)).toBe(true)

    // 실행
    await rm(paths.reflectionSessions)
    await runtime.launch(first.run)

    // 확인
    expect(statSync(paths.reflectionSessions).isDirectory()).toBe(true)
  }, 30_000)

  test.skipIf(process.platform === "win32")(
    "#given a fresh identity #when the backfill creates its runtime dirs #then they are owner-only (0700)",
    async () => {
      // 준비
      const root = await mkdtemp(join(tmpdir(), "omo-memory-identity-runtime-backfill-mode-"))
      roots.push(root)
      const paths = buildIdentityPaths(root, "agent-mode")
      const identity = identityContext({
        identity: "agent-mode",
        paths,
        durableRoot: paths.root,
      })
      const ctx = componentContext()
      const runtime = createIdentityRuntime(identity, {
        loadConfig,
        cwd: () => root,
        resolveModelRegistry: async () => undefined,
        logger: ctx.logger,
      })
      const reserved = await runtime.store.tryReserve({
        trigger: "manual",
        conversationIds: ["conversation-a"],
        snapshots: [],
      })
      if (reserved.status !== "active") throw new Error("expected an active manual reservation")

      // 실행
      await runtime.launch(reserved.run)

      // 확인
      for (const dir of [paths.reflectionSessions, paths.viewers, paths.pushQueue]) {
        expect(statSync(dir).mode & 0o777).toBe(0o700)
      }
    },
    30_000,
  )
})
