// omo 원본 omo-senpi `components/memory/worker/dream-dispatch.integration.test.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: 실제 opencode supervisor와 CLI 가짜 모델 목록을 쓴다. people 설정을 끄거나 한도를 바꾸는 사례는 이 플러그인에 없다.
import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, realpathSync } from "node:fs"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { auditMemoryRepo } from "../../../src/memory/core/audit"
import { GitMemoryRepo } from "../../../src/memory/core/git"
import { buildIdentityPaths } from "../../../src/memory/core/identity/layout"
import type { MemoryIdentity } from "../../../src/memory/core/identity/resolve"
import { loadDreamPersona } from "../../../src/memory/core/reflection/assets/assets"
import type { ReservedRun } from "../../../src/memory/core/reflection/machine"
import { memoryConfig } from "../../../src/memory/worker/config"
import { createModelRegistry } from "../../../src/memory/worker/model-registry"
import { SenpiSubprocessRunner } from "../../../src/memory/worker/runner"
import type { ReflectionSpawnArgs } from "../../../src/memory/worker/spawn"
import { readSettings } from "../../../src/options"
import { rmEfaultTolerant } from "../teardown.test-support"

const childFixture = join(import.meta.dir, "__fixtures__", "dream-child.ts")
const supervisorFixture = join(import.meta.dir, "../../../src/memory/worker/memory-run-supervisor.ts")
const roots: string[] = []

afterEach(async () =>
  Promise.all(
    roots
      .splice(0)
      .map((root) => rmEfaultTolerant(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })),
  ),
)

async function launchDream(
  options: { readonly seedLedgers?: boolean; readonly targetDoc?: string; readonly auditFixture?: boolean } = {},
): Promise<{
  readonly identity: MemoryIdentity
  readonly baseSha: string
  readonly result: Awaited<ReturnType<SenpiSubprocessRunner["launch"]>>
  readonly spawn: ReflectionSpawnArgs
}> {
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), "memory-dream-dispatch-")))
  roots.push(root)
  const identity: MemoryIdentity = {
    id: "agent-test",
    safeSlug: "agent-test",
    paths: buildIdentityPaths(root, "agent-test"),
  }
  const repo = new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.id })
  await repo.init({
    seedFiles: [
      { relativePath: "system/base.md", content: "---\ndescription: Base\n---\nBase.\n" },
      ...(options.auditFixture
        ? [
            { relativePath: ".gitattributes", content: "*.md text eol=lf\n" },
            {
              relativePath: "system/boundaries.md",
              content: "---\ndescription: Boundaries\nread_only: true\n---\nExact user instruction.\n",
            },
            { relativePath: "reference/a.md", content: "---\ndescription: Link\n---\n[[reference/moved.md]]\n" },
            {
              relativePath: "reference/moved-here.md",
              content: "---\ndescription: Moved content\n---\nMoved content.\n",
            },
            { relativePath: "reference/dup1.md", content: "---\ndescription: Duplicate one\n---\nShared content.\n" },
            { relativePath: "reference/dup2.md", content: "---\ndescription: Duplicate two\n---\nShared content.\n" },
            { relativePath: "scratch/stray.md", content: "---\ndescription: Stray\n---\nStray content.\n" },
          ]
        : []),
      ...(options.targetDoc === undefined
        ? []
        : [{ relativePath: options.targetDoc, content: "---\ndescription: Style\n---\nOriginal.\n" }]),
    ],
  })
  const baseSha = await repo.head()
  if (!baseSha) throw new Error("expected fixture base SHA")
  if (options.seedLedgers !== false) {
    await mkdir(join(identity.paths.runtime, "dream"), { recursive: true })
    await writeFile(
      join(identity.paths.runtime, "skills-usage.json"),
      `${JSON.stringify({
        review: { count: 2, lastUsedAt: "2026-08-01T00:00:00.000Z" },
      })}\n`,
    )
    await writeFile(
      join(identity.paths.runtime, "dream", "state.json"),
      `${JSON.stringify({
        last_dream_at: "2026-07-01T00:00:00.000Z",
        lastRunId: "prior-run",
      })}\n`,
    )
  }

  const loaded = memoryConfig(readSettings({
    memory: { reflection: { category: "quick", merge: "auto", sandbox: "off" } },
    categories: { quick: { model: "omo-mock/mock-1", variant: "high" } },
  }, (issue) => { throw new Error(issue) }))
  const registry = createModelRegistry([{
    providerID: "omo-mock", id: "mock-1", modelID: "mock-1", enabled: true,
    limit: { context: 1_000_000, output: 32_000 }, cost: [],
  }])
  const calls: ReflectionSpawnArgs[] = []
  const opencodeLauncher = join(root, "fake-opencode.mjs")
  await writeFile(opencodeLauncher, `if (process.argv.slice(2).join(" ") !== "models --standalone") throw new Error("unexpected probe"); console.log("omo-mock/mock-1")`)
  const runner = new SenpiSubprocessRunner({
    identity,
    reservation: {
      readState: async () => ({}),
      complete: async (_runId, outcome) => ({ outcome }),
    },
    resolveModelRegistry: async () => registry,
    loadConfig: () => loaded,
    cwd: root,
    env: options.seedLedgers === false ? { DREAM_FIXTURE_EMPTY_LEDGERS: "1" } : {},


    deadlineMs: 20_000,
    supervisorPath: supervisorFixture,
    opencodeCommand: process.execPath,
    opencodePrefixArgs: [opencodeLauncher],
    sandbox: (spawn) => {
      calls.push(spawn)
      return {
        ...spawn,
        command: process.execPath,
        args: [options.auditFixture ? join(import.meta.dir, "__fixtures__", "dream-audit-child.ts") : childFixture],
      }
    },
  })
  const run: ReservedRun = {
    runId: "dream-run-1",
    request: {
      trigger: "dream",
      origin: "manual",
      conversationIds: [],
      snapshots: [],
      ...(options.targetDoc === undefined ? {} : { targetDoc: options.targetDoc }),
    },
  }
  const result = await runner.launch(run)
  const spawn = calls[0]
  if (!spawn) throw new Error("expected dream spawn")
  return { identity, baseSha, result, spawn }
}

describe("dream worker dispatch", () => {
  test("#given three structural defects #when dream receives the audit #then repairs validate and merge", async () => {
    const item = await launchDream({ auditFixture: true })
    expect(item.result.outcome).toBe("merged")
    const repo = item.identity.paths.repo
    const gitRepo = new GitMemoryRepo({ dir: repo, agentId: item.identity.id })
    expect(await readFile(join(repo, "reference/a.md"), "utf8")).toContain("[[reference/moved-here.md]]")
    expect(await readFile(join(repo, "reference/dup1.md"), "utf8")).toContain("Shared content.")
    expect(await readFile(join(repo, "reference/dup2.md"), "utf8")).toContain("[[reference/dup1.md]]")
    expect(existsSync(join(repo, "scratch/stray.md"))).toBe(false)
    expect(await gitRepo.show("HEAD", "reference/stray.md")).toBe(await gitRepo.show(item.baseSha, "scratch/stray.md"))
    expect(await gitRepo.show("HEAD", "system/boundaries.md")).toBe(
      await gitRepo.show(item.baseSha, "system/boundaries.md"),
    )
    expect(Object.values((await auditMemoryRepo(repo)).counts).every((count) => count === 0)).toBe(true)
    const report = await readFile(join(item.identity.paths.reflection, "runs", "dream-run-1", "child-stdout.log"), "utf8")
    expect(report).toContain("fixed link_dangling 1, content_duplicate 1, path_orphan 1 / left none")
  }, 30_000)

  test("#given a dream #when the worker launches #then it selects dream inputs and the plugin's fixed people policy", async () => {
    const item = await launchDream()
    const expectedPolicy = { version: 1, people: { enabled: true, max_entries: 40, max_entry_chars: 200 } }

    expect(item.result.outcome).toBe("merged")
    expect(await readFile(item.spawn.paths.persona, "utf8")).toBe(loadDreamPersona().markdown)
    expect(basename(item.spawn.env.SKILLS_USAGE_PATH ?? "")).toBe("skills-usage.json")
    expect(basename(item.spawn.env.DREAM_STATE_PATH ?? "")).toBe("dream-state.json")
    expect(basename(item.spawn.env.DREAM_POLICY_PATH ?? "")).toBe("dream-policy.json")
    expect(JSON.parse(await readFile(item.spawn.env.DREAM_POLICY_PATH ?? "", "utf8"))).toEqual(expectedPolicy)
  }, 30_000)

  test("#given absent dream ledgers #when the worker launches #then it supplies readable empty objects", async () => {


    const item = await launchDream({ seedLedgers: false })

    expect(item.result.outcome).toBe("merged")
    expect(JSON.parse(await readFile(item.spawn.env.SKILLS_USAGE_PATH ?? "", "utf8"))).toEqual({})
    expect(JSON.parse(await readFile(item.spawn.env.DREAM_STATE_PATH ?? "", "utf8"))).toEqual({})
  }, 30_000)

  test("#given a memory document target #when the dream completes #then only that document is merged", async () => {

    const targetDoc = "reference/style.md"

    const item = await launchDream({ targetDoc })
    const repo = new GitMemoryRepo({ dir: item.identity.paths.repo, agentId: item.identity.id })
    const commits = await repo.log({ range: `${item.baseSha}..HEAD`, includePaths: true })
    const ledger = JSON.parse(await readFile(join(item.identity.paths.reflection, "runs", "dream-run-1", "ledger.json"), "utf8"))

    expect(item.result.outcome).toBe("merged")
    expect(await readFile(join(item.identity.paths.repo, targetDoc), "utf8")).toContain("Maintained by dream")
    expect(new Set(commits.flatMap((commit) => commit.paths ?? []))).toEqual(new Set([targetDoc]))
    expect(item.spawn.env.DREAM_TARGET_PATH).toBe(join(item.spawn.paths.worktree, targetDoc))
    expect(ledger.targetDoc).toBe(targetDoc)
  }, 30_000)
})
