// omo 원본 omo-senpi `components/memory/project-memory-grants.test.ts`(oh-my-openagent 12aa4f6e90)를 옮겼다.
// 바꾼 점: opencode에는 senpi 파일시스템 정책(`policy-guard.ts`)이 없고 guard 한 곳에서 막는다(`src/memory/guard.ts`). 그래서 omo가
// 정책(`decide`)과 senpi guard(`tool_call`)로 확인한 사례는 플러그인 guard의 `execute.before`로 확인한다. 정책의 `enumerate`는 opencode
// `grep` 도구, `write`는 `write` 도구이다. 훅 입력 모양은 `guard.test.ts` 머리의 실측 기록(E40)과 같다.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"

import { identityContext } from "../../src/memory/context"
import { buildIdentityPaths } from "../../src/memory/core/identity/layout"
import { createMemoryGuard } from "../../src/memory/guard.ts"
import { grantProjectMemoryRead, isGrantedProjectMemoryRead, revokeProjectMemoryReads } from "../../src/memory/project-memory-grants.ts"
import type { MemorySession } from "../../src/memory/sessions.ts"
import { resolveIdentityRunPaths } from "../../src/memory/transient-identity.ts"
import { AUTOMOUNT_TRIGGER_CASES, withAutomountTrap } from "./sandbox/automount-trap.test-support"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function linkDir(target: string, path: string): void {
  symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir")
}

function boundSession(memoryRoot: string, identity: string): MemorySession {
  const run = resolveIdentityRunPaths({ identity, identityPaths: buildIdentityPaths(memoryRoot, identity), memoryRoot, oneShot: false })
  return {
    identity, paths: run.paths, durableRoot: run.durableRoot, run, observedVersions: new Map(), observedAliases: new Map(),
    projectScope: { memoryRoot, autoIdentity: "path" },
  }
}

function projectGrantFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "project-grants-")))
  roots.push(root)
  const memoryRoot = join(root, "memory")
  const workspace = join(root, "workspace")
  mkdirSync(workspace, { recursive: true })
  const session = boundSession(memoryRoot, "own")
  mkdirSync(session.paths.repo, { recursive: true })
  const foreignRoot = join(memoryRoot, "agents", "foreign")
  const foreignRepo = join(foreignRoot, "repo")
  const foreignFile = join(foreignRepo, "reference", "deploy.md")
  mkdirSync(join(foreignRepo, "reference"), { recursive: true })
  writeFileSync(foreignFile, "deploy")
  const gitConfig = join(foreignRepo, ".git", "config")
  mkdirSync(join(foreignRepo, ".git"), { recursive: true })
  mkdirSync(join(foreignRoot, "runtime"), { recursive: true })
  writeFileSync(gitConfig, "[core]")
  const own = identityContext(session)
  const guard = createMemoryGuard({ sessions: { get: async () => session }, directory: workspace, memoryRoot, home: root, log: () => {} })
  let calls = 0
  const call = (tool: string, input: Record<string, unknown>) =>
    guard.before({ tool, info: { name: tool }, sessionID: "ses_1", id: `call_${(calls += 1)}`, input }).then(
      () => "allowed" as const,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    )
  return { root, memoryRoot, workspace, session, own, foreignRoot, foreignRepo, foreignFile, gitConfig, call }
}

describe("project memory read grants (#10044)", () => {
  test("#given a project identity the resolver returned #when its note is read #then the guard allows it", async () => {
    // given
    const setup = projectGrantFixture()
    await grantProjectMemoryRead(setup.own, setup.foreignRepo)

    // when / then
    expect(await setup.call("read", { path: setup.foreignFile })).toBe("allowed")
  })

  test("#given a granted project identity #when its notes are written, enumerated, or its git metadata read #then each stays denied", async () => {
    // given
    const setup = projectGrantFixture()
    await grantProjectMemoryRead(setup.own, setup.foreignRepo)

    // when / then
    expect(await setup.call("write", { path: setup.foreignFile, content: "x" })).toContain("cross-identity memory access denied")
    expect(await setup.call("grep", { pattern: "x", path: setup.foreignRepo })).toContain("cross-identity memory access denied")
    expect(await setup.call("read", { path: setup.gitConfig })).toContain("cross-identity memory access denied")
    expect(await setup.call("read", { path: join(setup.foreignRoot, "runtime") })).toContain("cross-identity memory access denied")
  })

  test("#given a granted project identity #when a read names a directory or a missing note inside its repo #then the read stays denied", async () => {
    // given - opencode `read` lists a directory (`core/src/tool/plugin/read.ts` "Read directory"); senpi `read` has no listing, so omo never opened one.
    const setup = projectGrantFixture()
    await grantProjectMemoryRead(setup.own, setup.foreignRepo)
    linkDir(join(setup.foreignRepo, "reference"), join(setup.foreignRepo, "alias"))

    // when / then
    expect(await setup.call("read", { path: join(setup.foreignRepo, "reference") })).toContain("cross-identity memory access denied")
    expect(await setup.call("read", { path: join(setup.foreignRepo, "alias") })).toContain("cross-identity memory access denied")
    // opencode `read` answers a missing file with up to 3 similar names from its folder (`read.ts` "Did you mean one of these?"),
    // so a missing target is not granted either; senpi `read` only reports it missing.
    expect(await setup.call("read", { path: join(setup.foreignRepo, "reference", "missing.md") })).toContain("cross-identity memory access denied")
    expect(await setup.call("read", { path: join(setup.foreignRepo, "draft", "missing.md") })).toContain("cross-identity memory access denied")
  })

  test("#given no grant #when a project identity's note is read #then it stays denied", async () => {
    // given
    const setup = projectGrantFixture()

    // when / then
    expect(await setup.call("read", { path: setup.foreignFile })).toContain("cross-identity memory access denied")
  })

  test("#given a grant on one session's identity #when another bound identity reads the same note #then it stays denied", async () => {
    // given
    const first = projectGrantFixture()
    const second = projectGrantFixture()
    await grantProjectMemoryRead(first.own, first.foreignRepo)

    // when / then
    expect(await second.call("read", { path: second.foreignFile })).toContain("cross-identity memory access denied")
    expect(isGrantedProjectMemoryRead(second.own, first.foreignFile)).toBe(false)
  })

  test("#given a granted project repo #when a read names its git metadata in another case or its system tree #then the grant does not cover it", async () => {
    // given
    const { own, foreignRepo } = projectGrantFixture()
    mkdirSync(join(foreignRepo, "system"), { recursive: true })
    writeFileSync(join(foreignRepo, "system", "persona.md"), "persona")
    await grantProjectMemoryRead(own, foreignRepo)

    // when / then
    expect(isGrantedProjectMemoryRead(own, join(foreignRepo, ".GIT", "config"))).toBe(false)
    expect(isGrantedProjectMemoryRead(own, join(foreignRepo, "system", "persona.md"))).toBe(false)
    expect(isGrantedProjectMemoryRead(own, foreignRepo)).toBe(false)
  })

  test("#given a symlink committed inside a granted repo #when it points at another identity's memory #then a read through it is not granted", async () => {
    // given
    const { own, memoryRoot, foreignRepo } = projectGrantFixture()
    const elsewhere = join(memoryRoot, "agents", "third", "repo")
    mkdirSync(elsewhere, { recursive: true })
    writeFileSync(join(elsewhere, "secret.md"), "secret")
    symlinkSync(elsewhere, join(foreignRepo, "escape"))
    await grantProjectMemoryRead(own, foreignRepo)

    // when / then
    expect(isGrantedProjectMemoryRead(own, join(foreignRepo, "escape", "secret.md"))).toBe(false)
  })

  test("#given a granted repo later replaced by a link into a third identity #when a note is read through it #then the grant no longer covers it", async () => {
    // given
    const { own, memoryRoot, foreignRepo } = projectGrantFixture()
    const third = join(memoryRoot, "agents", "third", "repo")
    mkdirSync(join(third, "reference"), { recursive: true })
    writeFileSync(join(third, "reference", "secret.md"), "secret")
    await grantProjectMemoryRead(own, foreignRepo)

    // when
    renameSync(foreignRepo, `${foreignRepo}-moved`)
    linkDir(third, foreignRepo)

    // then
    expect(isGrantedProjectMemoryRead(own, join(foreignRepo, "reference", "secret.md"))).toBe(false)
  })

  test("#given a granted repo #when a note that does not exist yet is read #then the grant still covers it so the read reports it missing", async () => {
    // given
    const { own, foreignRepo } = projectGrantFixture()
    await grantProjectMemoryRead(own, foreignRepo)

    // when / then
    expect(isGrantedProjectMemoryRead(own, join(foreignRepo, "reference", "missing.md"))).toBe(true)
    expect(isGrantedProjectMemoryRead(own, join(foreignRepo, "draft", "missing.md"))).toBe(true)
  })

  test("#given a granted repo reached through a linked alias #when a nested missing note is read #then the remainder lands under the native repo path", async () => {
    // given
    const { own, workspace, foreignRepo } = projectGrantFixture()
    const alias = join(workspace, "repo-alias")
    linkDir(foreignRepo, alias)
    await grantProjectMemoryRead(own, foreignRepo)

    // when / then
    expect(isGrantedProjectMemoryRead(own, `${alias}/new/dir/note.md`)).toBe(true)
    expect(isGrantedProjectMemoryRead(own, `${alias}/new/system/note.md`)).toBe(true)
    expect(isGrantedProjectMemoryRead(own, `${alias}/system/new/note.md`)).toBe(false)
  })

  test("#given a granted repo #when a missing remainder carries dot, dot-dot, or empty segments #then no read is granted", async () => {
    // given
    const { own, foreignRepo } = projectGrantFixture()
    writeFileSync(join(foreignRepo, "note.md"), "root note")
    await grantProjectMemoryRead(own, foreignRepo)

    // when / then
    expect(isGrantedProjectMemoryRead(own, join(foreignRepo, "note.md"))).toBe(true)
    const remainders = ["missing/../note.md", "a/./b", "a//b", "new/dir/"]
    const granted = remainders.map((remainder) => [remainder, isGrantedProjectMemoryRead(own, `${foreignRepo}/${remainder}`)])
    // Win32 collapses `missing/..` lexically before the kernel sees the path, so the raw opener reads the same
    // note.md and granting it is correct there; POSIX keeps `missing/..` a real lookup, which fails.
    const expected = (remainder: string) => process.platform === "win32" && remainder === "missing/../note.md"
    expect(Object.fromEntries(granted)).toEqual(Object.fromEntries(remainders.map((remainder) => [remainder, expected(remainder)])))
  })

  test("#given a dangling link in a granted repo #when a read names it #then it is not treated as a missing note", async () => {
    // given
    const { own, memoryRoot, foreignRepo } = projectGrantFixture()
    const ghost = join(foreignRepo, "reference", "ghost.md")
    symlinkSync(join(memoryRoot, "agents", "third", "later.md"), ghost)
    await grantProjectMemoryRead(own, foreignRepo)

    // when / then
    expect(isGrantedProjectMemoryRead(own, ghost)).toBe(false)
  })

  test("#given a granted repo #when resolution fails for a non-missing reason #then no read is granted", async () => {
    const { own, foreignRepo, foreignFile } = projectGrantFixture()
    await grantProjectMemoryRead(own, foreignRepo)

    expect(isGrantedProjectMemoryRead(own, `${foreignFile}/missing.md`)).toBe(false)
    expect(
      isGrantedProjectMemoryRead(own, foreignFile, {
        realpath: (input) => {
          if (input === foreignFile) throw Object.assign(new Error("permission denied"), { code: "EACCES" })
          return realpathSync.native(input)
        },
      }),
    ).toBe(false)
  })

  test("#given a granted repo #when a missing remainder sits under a FILE and resolution reports ENOENT (as Windows does) #then no read is granted", async () => {
    const { own, foreignRepo, foreignFile } = projectGrantFixture()
    await grantProjectMemoryRead(own, foreignRepo)
    const below = `${foreignFile}/missing.md`

    expect(
      isGrantedProjectMemoryRead(own, below, {
        realpath: (input) => {
          if (input === below) throw Object.assign(new Error("no such file"), { code: "ENOENT" })
          return realpathSync.native(input)
        },
      }),
    ).toBe(false)
  })

  test("#given dot-dot after a link out of a granted repo #when raw and built-in reads are checked #then each verdict agrees with its opener", async () => {
    // given
    const { own, memoryRoot, workspace, foreignRepo, call } = projectGrantFixture()
    const outside = join(memoryRoot, "agents", "third", "subdir")
    mkdirSync(join(outside, "..", "reference"), { recursive: true })
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, "..", "reference", "deploy.md"), "third")
    linkDir(outside, join(foreignRepo, "jump"))
    await grantProjectMemoryRead(own, foreignRepo)
    const target = `${foreignRepo}/jump/../reference/deploy.md`

    // when
    const granted = isGrantedProjectMemoryRead(own, target)

    // then
    expect(readFileSync(resolve(target), "utf8")).toBe("deploy")
    expect(readFileSync(target, "utf8")).toBe(process.platform === "win32" ? "deploy" : "third")
    expect(granted).toBe(process.platform === "win32")
    expect(isGrantedProjectMemoryRead(own, resolve(target))).toBe(true)
    expect(await call("read", { path: target })).toBe("allowed")
    for (const raw of [target, relative(workspace, foreignRepo) + "/jump/../reference/deploy.md"]) {
      expect(await call("vendor_read", { path: raw })).toEqual(process.platform !== "win32" ? expect.stringContaining("denied") : "allowed")
    }
    expect(isGrantedProjectMemoryRead(own, `${foreignRepo}/jump/../reference/missing.md`)).toBe(process.platform === "win32")
    expect(isGrantedProjectMemoryRead(own, `${foreignRepo}/jump/../draft/missing.md`)).toBe(process.platform === "win32")
  })

  test("#given a granted project repo #when the grants are revoked #then its notes are denied again", async () => {
    // given
    const setup = projectGrantFixture()
    await grantProjectMemoryRead(setup.own, setup.foreignRepo)

    // when
    revokeProjectMemoryReads(setup.own)

    // then
    expect(await setup.call("read", { path: setup.foreignFile })).toContain("cross-identity memory access denied")
  })

  test("#given a granted session #when its binding is looked up again #then the same identity context carries the grant", async () => {
    // given - grants hang off the per-binding context object (omo createMemoryIdentityContext is once per binding).
    const setup = projectGrantFixture()
    await grantProjectMemoryRead(setup.own, setup.foreignRepo)

    // when
    const again = identityContext(setup.session)

    // then
    expect(again).toBe(setup.own)
    expect(isGrantedProjectMemoryRead(again, setup.foreignFile)).toBe(true)
  })
})

describe("project memory read grants never resolve a macOS automount trigger (#11545)", () => {
  test.each([...AUTOMOUNT_TRIGGER_CASES])(
    "#given a granted project and a read of %s on darwin #when the grant is checked #then it is not granted and the trigger is never resolved",
    async (path) => {
      const { own, foreignRepo } = projectGrantFixture()
      await grantProjectMemoryRead(own, foreignRepo)
      const touched = await withAutomountTrap(() => {
        expect(isGrantedProjectMemoryRead(own, path)).toBe(false)
      })
      expect(touched).toEqual([])
    },
  )
})

// Grant containment contract row (security): the segment-wise walk never grants a read through a link out of the granted repo.
test("#given a link out of a granted repo, an unresolvable segment and dot-dot #when a read names it #then it is not granted", async () => {
  const { own, memoryRoot, foreignRepo } = projectGrantFixture()
  const outside = join(memoryRoot, "agents", "third", "subdir")
  mkdirSync(outside, { recursive: true })
  linkDir(outside, join(foreignRepo, "link-to-other"))
  await grantProjectMemoryRead(own, foreignRepo)

  expect(isGrantedProjectMemoryRead(own, `${foreignRepo}/link-to-other/missing/../secret.md`)).toBe(false)
})
