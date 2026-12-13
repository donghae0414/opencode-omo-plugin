import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { userHomeDir } from "../../../../src/memory/core/identity/home-directory"
import {
  AGENTS_DIRNAME,
  buildIdentityPaths,
  defaultMemoryRoot,
  REPO_DIRNAME,
  RUNTIME_DIRNAME,
  RUNTIME_SUBDIRNAMES,
} from "../../../../src/memory/core/identity/layout"

describe("memory identity layout constants", () => {
  it("#given the layout module #when constants are inspected #then they pin the decided directory names", () => {
    // given / when / then
    expect(AGENTS_DIRNAME).toBe("agents")
    expect(REPO_DIRNAME).toBe("repo")
    expect(RUNTIME_DIRNAME).toBe("runtime")
    expect([...RUNTIME_SUBDIRNAMES]).toEqual([
      "locks",
      "transcripts",
      "reflection",
      "reflection-sessions",
      "worktrees",
      "viewers",
      "push-queue",
      "facts-queue",
      "facts",
      "notices",
      "recall",
    ])
  })
})

describe("defaultMemoryRoot", () => {
  it("#given the plugin #when the default root is computed #then it is ~/.opencode-omo/memory", () => {
    // given / when
    const root = defaultMemoryRoot()
    // then
    expect(root).toBe(join(userHomeDir(), ".opencode-omo", "memory"))
  })
})

describe("buildIdentityPaths", () => {
  it("#given a memory root and id #when paths are built #then the decided layout shape is produced", () => {
    // given
    const memoryRoot = "/mem"
    const id = "backend-lead-0123abcd"
    // when
    const paths = buildIdentityPaths(memoryRoot, id)
    // then
    const root = join(memoryRoot, "agents", id)
    const runtime = join(root, "runtime")
    expect(paths.root).toBe(root)
    expect(paths.repo).toBe(join(root, "repo"))
    expect(paths.runtime).toBe(runtime)
    expect(paths.locks).toBe(join(runtime, "locks"))
    expect(paths.transcripts).toBe(join(runtime, "transcripts"))
    expect(paths.reflection).toBe(join(runtime, "reflection"))
    expect(paths.reflectionSessions).toBe(join(runtime, "reflection-sessions"))
    expect(paths.worktrees).toBe(join(runtime, "worktrees"))
    expect(paths.viewers).toBe(join(runtime, "viewers"))
    expect(paths.pushQueue).toBe(join(runtime, "push-queue"))
    expect(paths.factsQueue).toBe(join(runtime, "facts-queue"))
    expect(paths.facts).toBe(join(runtime, "facts"))
    expect(paths.notices).toBe(join(runtime, "notices"))
    expect(paths.recall).toBe(join(runtime, "recall"))
    expect(paths.recallLedger).toBe(join(runtime, "recall", "ledger"))
    expect(paths.recallPending).toBe(join(runtime, "recall", "pending"))
  })

  it("#given the recall runtime tree #when paths are built #then no receipts log is declared", () => {
    // given / when
    const paths = buildIdentityPaths("/mem", "backend-lead-0123abcd")
    // then
    expect(Object.values(paths).some((path) => path.endsWith("receipts.jsonl"))).toBe(false)
  })

  it("#given built paths #when runtime subdirs are enumerated #then every declared subdir is present under runtime", () => {
    // given
    const paths = buildIdentityPaths("/mem", "abc-0123abcd")
    // when
    const allPaths = Object.values(paths)
    // then
    for (const subdir of RUNTIME_SUBDIRNAMES) {
      expect(allPaths).toContain(join(paths.runtime, subdir))
    }
  })
})
