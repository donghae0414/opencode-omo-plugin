// senpi omo-senpi `components/memory/worker/spawn-payload.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 도구 목록 대신 숨은 OpenCode 에이전트의 실제 컨텍스트 필터를 검사한다. 실제 CLI 대신 명시적인 실행 경로를 준다. dream 사례는 dream persona가 있는 3b에서 검사한다.
import { afterEach, expect, test } from "bun:test"
import { existsSync, realpathSync } from "node:fs"
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GitMemoryRepo } from "../../../src/memory/core/git"
import { createReflectionWorktree, discardReflectionWorktree } from "../../../src/memory/core/reflection/worktree"
import { prepareReflectionSpawn } from "../../../src/memory/worker/spawn-payload"
import { rmEfaultTolerant } from "../teardown.test-support"

import { Agent } from "@opencode/schema/agent"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import type { SessionContext, SessionHooks } from "@opencode/plugin/promise/session"
import { reflectionPersonaPath, registerReflectionChild } from "../../../src/memory/reflection-child"

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rmEfaultTolerant(root, { recursive: true, force: true })))
})

async function payload() {
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), "memory-audit-payload-")))
  roots.push(root)
  const repo = new GitMemoryRepo({ dir: join(root, "repo"), agentId: "audit-fixture" })
  await repo.init({
    seedFiles: [{ relativePath: "system/persona.md", content: "---\ndescription: Persona\n---\nFixture persona.\n" }],
  })
  const worktree = await createReflectionWorktree(repo, "audit-fixture", join(root, "worktrees"))
  await mkdir(join(worktree.dir, "reference"))
  await writeFile(
    join(worktree.dir, "reference/only-worktree.md"),
    "---\ndescription: Legacy target\n---\n[[notes/token=abc123456.md]]\n",
  )
  try {
    const prepared = await prepareReflectionSpawn({
      run: {
        runId: "reflection-audit",
        request: { trigger: "manual", conversationIds: [], snapshots: [] },
      },
      worktree,
      reflectionSessionsDir: join(root, "sessions"),
      category: "quick",
      model: "fixture/model",
      env: {},
      opencodeCommand: "/custom/opencode",
      otherPlugins: ["fixture-provider"],
      mergePolicy: "auto",
      skillsUsageSource: join(root, "skills.json"),
      memoryUsageSource: join(root, "usage.json"),
      dreamStateSource: join(root, "dream.json"),
      peoplePolicy: { enabled: false, max_entries: 40, max_entry_chars: 200 },
      systemTokenBudget: 30000,
      systemTokenTarget: 24000,
    })
    return { prepared, parentRepo: repo.dir }
  } finally {
    await discardReflectionWorktree(repo, worktree.dir, worktree.branch)
  }
}

test("#given a reflection run #when it starts #then the child gets the file tools the persona needs and nothing else (#15772)", async () => {
  const { prepared } = await payload()
  expect(prepared.args).toEqual([
    "run", "--standalone", "--archived", "--format", "json", "--auto", "--agent", "memory-reflection", "-m",
    "fixture/model", await readFile(prepared.paths.prompt, "utf8"),
  ])
  expect(prepared.env.OPENCODE_CONFIG_CONTENT).toBe('{"plugins":["-fixture-provider"]}')
  expect(prepared.env.MEMORY_DIR).toBe(prepared.paths.worktree)
  expect(prepared.env.TRANSCRIPT_PATH).toBe(prepared.paths.transcript)
  const persona = reflectionPersonaPath(prepared.env)
  expect(persona).toBe(prepared.paths.persona)
  if (!persona) throw new Error("missing reflection persona")
  const request: SessionContext = {
    agent: Agent.ID.make("memory-reflection"), sessionID: Session.ID.create(), model: Model.Ref.parse("fixture/model"),
    messages: [], options: {}, system: [],
    tools: Object.fromEntries(["edit", "glob", "grep", "list", "patch", "read", "shell", "write", "task", "webfetch"].map(
      (name) => [name, { description: name, input: { type: "object" } }],
    )),
  }
  const registration = { dispose: async () => {} }
  await registerReflectionChild({
    agent: { transform: async () => registration },
    session: { hook: async <Name extends keyof SessionHooks>(name: Name, callback: (event: SessionHooks[Name]) => void | Promise<void>) => {
      if (name !== "context") throw new Error(`unexpected hook: ${name}`)
      await callback(request as SessionHooks[Name])
      return registration
    } },
  }, persona)
  expect(Object.keys(request.tools).sort()).toEqual(["edit", "glob", "grep", "list", "patch", "read", "shell", "write"])
})

test("#given a reflection run #when it starts #then audit input is absent", async () => {
  const { prepared } = await payload()
  expect(prepared.env.AUDIT_PATH).toBeUndefined()
  expect(existsSync(join(prepared.paths.sessionDir, "audit.json"))).toBe(false)
})

test("#given a reflection run #when it starts #then it carries the system token estimate, budget and target the finalization checks (#15054)", async () => {
  const { prepared } = await payload()
  const path = prepared.env.SYSTEM_TOKENS_PATH
  if (!path) throw new Error("reflection system token input missing")
  const estimate = JSON.parse(await readFile(path, "utf8"))
  expect(estimate.files.map((file: { path: string }) => file.path)).toEqual(["system/persona.md"])
  expect(estimate.totalTokens).toBeGreaterThan(0)
  expect(prepared.env.SYSTEM_TOKEN_BUDGET).toBe("30000")
  expect(prepared.env.SYSTEM_TOKEN_TARGET).toBe("24000")
  expect(prepared).toMatchObject({ kind: "reflection", systemTokenBudget: 30000, systemTokenTarget: 24000 })
})
