// senpi omo-senpi `components/memory/worker/spawn.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: OpenCode 실행 명령, fork 세션 id, 플러그인 설정과 옵션 변환을 쓴다. 패키지 루트 검사는 옮기지 않았다. dream 예산 사례는 dream persona가 있는 3b에서 검사한다.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "../../../src/memory/core/identity/layout"
import { type ReflectionWorktree } from "../../../src/memory/core/reflection/worktree"
import { type ReservedRun } from "../../../src/memory/core/reflection/machine"

import { readSettings } from "../../../src/options"
import { memoryConfig } from "../../../src/memory/worker/config"
import { GitMemoryRepo, createNodeGitExec } from "../../../src/memory/core/git"
import { prepareReflectionCandidateSpawn } from "../../../src/memory/worker/reflection-spawn-input"
import { prepareReflectionForkSpawn, prepareReflectionSpawn } from "../../../src/memory/worker/spawn"
import { realpathSync } from "node:fs"
import { rmEfaultTolerant } from "../teardown.test-support"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(
    roots
      .splice(0)
      .map((root) => rmEfaultTolerant(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })),
  )
})

function chmodFailure(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`chmod failed: ${code}`), { code })
}

async function root(): Promise<string> {
  const path = realpathSync.native(await mkdtemp(join(tmpdir(), "omo-memory-spawn-")))
  roots.push(path)
  return path
}

function worktreeAt(dir: string): ReflectionWorktree {
  const exec = createNodeGitExec()
  return {
    parent: new GitMemoryRepo({ dir, agentId: "agent-test", exec }), dir, branch: "reflection/test", baseSha: "base",
    gitFilePath: join(dir, ".git"), gitFileSnapshot: "gitdir: original\n", commonConfigPath: join(dir, "config"), commonConfigSnapshot: null, exec,
  }
}

const run: ReservedRun = {
  runId: "run-1",
  request: { trigger: "manual", conversationIds: [], snapshots: [] },
}

describe("worker payload mode relaxation", () => {
  test("#given reflection payload mode relaxation fails unexpectedly #when preparation runs #then the chmod failure is surfaced", async () => {
    const base = await root()
    const sessionDir = join(base, "sessions")

    const failure = await prepareReflectionSpawn({
      run,
      worktree: worktreeAt(base),
      reflectionSessionsDir: sessionDir,
      category: "quick",
      model: "provider/model",
      env: {},
      opencodeCommand: "/custom/opencode",
      mergePolicy: "auto",
      skillsUsageSource: join(base, "skills.json"),
      memoryUsageSource: join(base, "memory-usage.json"),
      dreamStateSource: join(base, "dream.json"),
      peoplePolicy: { enabled: true, max_entries: 40, max_entry_chars: 200 },
      chmodFile: async () => {
        throw chmodFailure("EACCES")
      },
    }).catch((error: unknown) => error)

    expect(failure).toMatchObject({ code: "EACCES" })
  })
})

describe("worker opencode prefix args", () => {
  const PREFIX_MARKER = "<marker>.js"

  function reflectionInput(base: string) {
    return {
      run,
      worktree: worktreeAt(base),
      reflectionSessionsDir: join(base, "sessions"),
      category: "quick",
      model: "provider/model",
      env: {},
      mergePolicy: "auto" as const,
      skillsUsageSource: join(base, "skills.json"),
      memoryUsageSource: join(base, "memory-usage.json"),
      dreamStateSource: join(base, "dream.json"),
      peoplePolicy: { enabled: true, max_entries: 40, max_entry_chars: 200 },
      opencodeCommand: "/custom/opencode",
      opencodePrefixArgs: [PREFIX_MARKER],
    }
  }

  test("#given opencodeCommand and opencodePrefixArgs #when a reflection spawn is prepared #then the command is preserved and args start with the prefix", async () => {
    const prepared = await prepareReflectionSpawn(reflectionInput(await root()))

    expect(prepared.command).toBe("/custom/opencode")
    expect(prepared.args[0]).toBe(PREFIX_MARKER)
  })


  test("#given opencodeCommand and opencodePrefixArgs #when a reflection fork spawn is prepared #then args start with the prefix before run/--fork", async () => {
    const base = await root()
    const prepared = await prepareReflectionForkSpawn({
      ...reflectionInput(base),
      parentSessionId: "ses_parent",
    })

    expect(prepared.args[0]).toBe(PREFIX_MARKER)
    expect(prepared.args.indexOf("run")).toBeGreaterThan(0)
    expect(prepared.args.indexOf("--fork")).toBeGreaterThan(prepared.args.indexOf("run"))
  })

  test("#given an extension-routed candidate #when quick and fork spawns are prepared #then both retain plugins but only quick selects the reflection persona", async () => {
    const base = await root()
    const input = { ...reflectionInput(base), loadExtensions: true, otherPlugins: ["fixture-provider"] }

    const quick = await prepareReflectionSpawn(input)
    const fork = await prepareReflectionForkSpawn({ ...input, parentSessionId: "ses_parent", parentCwd: base })

    expect({
      quickConfig: quick.env.OPENCODE_CONFIG_CONTENT,
      forkConfig: fork.env.OPENCODE_CONFIG_CONTENT,
      quickPersona: quick.env.OPENCODE_OMO_REFLECTION_PERSONA,
      forkPersona: fork.env.OPENCODE_OMO_REFLECTION_PERSONA,
      sentinel: quick.env.SENPI_MEMORY_REFLECTION,
    }).toEqual({ quickConfig: undefined, forkConfig: undefined, quickPersona: quick.paths.persona, forkPersona: undefined, sentinel: "1" })
    expect(fork.args).toEqual([
      PREFIX_MARKER, "run", "--standalone", "--archived", "-s", "ses_parent", "--fork", "--format", "json", "--auto", "-m",
      "provider/model", await readFile(fork.paths.prompt, "utf8"),
    ])
    expect(fork.cwd).toBe(base)
  })

  test("#given runner-style opencodePrefixArgs #when prepareReflectionCandidateSpawn builds the spawn #then the prefix is forwarded onto args", async () => {
    const base = await root()
    const prepared = await prepareReflectionCandidateSpawn({
      run,
      worktree: worktreeAt(base),
      mergePolicy: "auto",
      category: "quick",
      candidate: { model: "provider/model" },
      attempt: 1,
      hardDeadlineAt: Date.now() + 10_000,
      otherPlugins: [],
      config: memoryConfig(readSettings({}, () => {})).config,
      identity: { id: "agent-test", safeSlug: "agent-test", paths: buildIdentityPaths(base, "agent-test") },
      env: {},
      opencodeCommand: "/custom/opencode",
      opencodePrefixArgs: [PREFIX_MARKER],
    })

    expect(prepared.command).toBe("/custom/opencode")
    expect(prepared.args[0]).toBe(PREFIX_MARKER)
  })
})
