// omo 원본 memory-core `identity/project-scope.test.ts`(oh-my-openagent 12aa4f6e90)를 옮겼다.
// 바꾼 점: 이 플러그인의 identity는 `OMO_MEMORY_HOME` 환경 변수가 아니라 memory 루트 인자로 정한다. 그래서 `env` 대신 `memoryRoot`를
// 넘긴다. 상대 `OMO_MEMORY_HOME` 사례와 "루트를 넘기지 않은" 변형은 그 환경 변수가 없으므로 옮기지 않았다.
import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, realpathSync } from "node:fs"
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"

import * as resilientFs from "../../../../src/memory/core/fs/resilient"
import { createProjectIdentityResolver, type ProjectScopeFs } from "../../../../src/memory/core/identity/project-scope"
import { resolveAutoIdentity, resolveMemoryIdentity } from "../../../../src/memory/core/identity/resolve"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(identityDirs: (layout: { workspace: string; child: string; sibling: string }) => readonly string[]) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "project-scope-")))
  roots.push(root)
  const workspace = join(root, "workspace")
  const child = join(workspace, "projects", "child")
  const sibling = join(root, "sibling")
  for (const dir of [join(child, "src"), sibling]) mkdirSync(dir, { recursive: true })
  const memoryRoot = join(root, "memory")
  for (const dir of identityDirs({ workspace, child, sibling })) {
    mkdirSync(resolveMemoryIdentity("auto", dir, memoryRoot).paths.repo, { recursive: true })
  }
  return { workspace, child, sibling, memoryRoot }
}

function countingFs(): { readonly fs: ProjectScopeFs; readonly calls: () => number } {
  let calls = 0
  const counted =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      calls += 1
      return call(...args)
    }
  return {
    fs: {
      realpath: counted((path: string) => realpath(path)),
      lstat: counted((path: string) => lstat(path)),
      stat: counted((path: string) => stat(path)),
      readFile: counted((path: string, encoding: "utf8") => readFile(path, encoding)),
      readdir: counted((path: string) => readdir(path)),
    },
    calls: () => calls,
  }
}

describe("createProjectIdentityResolver", () => {
  it("#given a child project with its own memory #when a file under it is touched #then that identity is returned", async () => {
    // given
    const { workspace, child, memoryRoot } = fixture(({ child }) => [child])
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot })

    // when
    const found = await resolver.forPath(join(child, "src", "index.ts"))

    // then
    expect(found?.projectDir).toBe(child)
    expect(found?.identity.id).toBe(resolveMemoryIdentity("auto", child, memoryRoot).id)
  })

  it("#given the session's own project has memory #when a file in it is touched #then nothing is returned", async () => {
    // given
    const { workspace, memoryRoot } = fixture(({ workspace }) => [workspace])
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot })

    // when / then
    expect(await resolver.forPath(join(workspace, "README.md"))).toBeUndefined()
  })

  it("#given a project outside the session's working tree has memory #when its file is touched #then it is never returned", async () => {
    // given
    const { workspace, sibling, memoryRoot } = fixture(({ sibling }) => [sibling])
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot })

    // when / then
    expect(await resolver.forPath(join(sibling, "notes.md"))).toBeUndefined()
  })

  it("#given no project under the file has memory #when it is touched #then nothing is returned and nothing is created", async () => {
    // given
    const { workspace, child, memoryRoot } = fixture(() => [])
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot })

    // when
    const found = await resolver.forPath(join(child, "src", "index.ts"))

    // then
    expect(found).toBeUndefined()
    expect(existsSync(resolveMemoryIdentity("auto", child, memoryRoot).paths.root)).toBe(false)
  })

  it("#given nested projects both with memory #when a file in the inner one is touched #then the nearest wins", async () => {
    // given
    const { workspace, child, memoryRoot } = fixture(({ workspace, child }) => [join(workspace, "projects"), child])
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot })

    // when / then
    expect((await resolver.forPath(join(child, "src", "index.ts")))?.projectDir).toBe(child)
    expect((await resolver.forPath(join(workspace, "projects", "other.md")))?.projectDir).toBe(
      join(workspace, "projects"),
    )
  })

  it("#given a directory was already resolved #when another file under it is touched #then the filesystem is not touched again", async () => {
    // given - a linked-in project too, so the scan and the link probes are part of the first touch.
    const { workspace, child, sibling, memoryRoot } = fixture(({ child, sibling }) => [child, sibling])
    symlinkSync(sibling, join(workspace, "linked"))
    const counter = countingFs()
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot, autoIdentity: "git", fs: counter.fs })

    // when
    const first = await resolver.forPath(join(child, "src", "a.ts"))
    const linkedFirst = await resolver.forPath(join(workspace, "linked", "a.ts"))
    const afterFirst = counter.calls()
    const second = await resolver.forPath(join(child, "src", "b.ts"))
    const linkedSecond = await resolver.forPath(join(workspace, "linked", "b.ts"))

    // then
    expect(afterFirst).toBeGreaterThan(0)
    expect(counter.calls()).toBe(afterFirst)
    expect(second?.identity.id).toBe(first?.identity.id ?? "missing")
    expect(linkedSecond?.projectDir).toBe(linkedFirst?.projectDir ?? "missing")
    expect(linkedFirst?.projectDir).toBe(sibling)
  })

  it("#given git mode #when files are touched #then no synchronous filesystem call runs", async () => {
    // given - every sync entry point the identity code can fall back to is watched.
    const { workspace, child, sibling, memoryRoot } = fixture(({ child, sibling }) => [child, sibling])
    symlinkSync(sibling, join(workspace, "linked"))
    const spies = (["existsSync", "statSync", "lstatSync", "readFileSync", "readdirSync", "realpathSync"] as const).map(
      (name) => spyOn(resilientFs, name),
    )
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot, autoIdentity: "git" })

    try {
      // when
      await resolver.forPath(join(child, "src", "a.ts"))
      await resolver.forPath(join(workspace, "linked", "a.ts"))

      // then
      expect(spies.map((spy) => spy.mock.calls.length)).toEqual(spies.map(() => 0))
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  it("#given a relative path #when it is touched #then it resolves against the session's working tree", async () => {
    // given
    const { workspace, child, memoryRoot } = fixture(({ child }) => [child])
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot })

    // when / then
    expect((await resolver.forPath("projects/child/src/index.ts"))?.projectDir).toBe(child)
  })

  it("#given a workspace that links a project in by symlink #when a file is touched through the link or by its real path #then the project's identity is returned", async () => {
    // given - Q's layout: a non-git workspace with `projects/omo -> /Volumes/.../omo`.
    const { workspace, sibling, memoryRoot } = fixture(({ sibling }) => [sibling])
    mkdirSync(join(workspace, "projects"), { recursive: true })
    symlinkSync(sibling, join(workspace, "projects", "linked"))
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot })
    const expected = resolveMemoryIdentity("auto", sibling, memoryRoot).id

    // when
    const throughLink = await resolver.forPath(join(workspace, "projects", "linked", "notes.md"))
    const byRealPath = await resolver.forPath(join(sibling, "src", "notes.md"))

    // then
    expect(throughLink?.identity.id).toBe(expected)
    expect(byRealPath?.identity.id).toBe(expected)
  })

  it("#given a link to an ancestor of the session root #when a file of an unrelated project is touched through it or directly #then that project is never in scope", async () => {
    // given - `ln -s <root> ws/up` would otherwise make every project under the root a linked project.
    const { workspace, sibling, memoryRoot } = fixture(({ sibling }) => [sibling])
    symlinkSync(join(workspace, ".."), join(workspace, "up"))
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot })

    // when / then
    expect(await resolver.forPath(join(workspace, "up", "sibling", "notes.md"))).toBeUndefined()
    expect(await resolver.forPath(join(sibling, "notes.md"))).toBeUndefined()
  })

  it("#given a link to a directory holding the memory root #when a project with memory beside the memory root is touched through it #then it is never in scope", async () => {
    // given - the memory root and a project with memory share one parent; the session links that parent.
    const { workspace, sibling } = fixture(() => [])
    const memoryRoot = join(sibling, "memory")
    const neighbour = join(sibling, "neighbour")
    mkdirSync(neighbour, { recursive: true })
    mkdirSync(resolveMemoryIdentity("auto", neighbour, memoryRoot).paths.repo, { recursive: true })
    symlinkSync(sibling, join(workspace, "shared"))

    // when
    const found = await createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot }).forPath(
      join(workspace, "shared", "neighbour", "a.ts"),
    )

    // then
    expect(found).toBeUndefined()
  })

  it("#given a symlink committed inside a git work tree #when a file through it is touched #then it is never followed", async () => {
    // given - a symlink that is the repository's own content, not a linked-in project.
    const { workspace, sibling, memoryRoot } = fixture(({ sibling }) => [sibling])
    mkdirSync(join(workspace, ".git"))
    symlinkSync(sibling, join(workspace, "linked"))
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot })

    // when / then
    expect(await resolver.forPath(join(workspace, "linked", "notes.md"))).toBeUndefined()
    expect(await resolver.forPath(join(sibling, "notes.md"))).toBeUndefined()
  })

  it("#given a linked worktree of a linked-in project #when a file in the worktree is touched #then git mode answers the main checkout and path mode the worktree's own memory", async () => {
    // given - a linked main checkout and its linked worktree, each with memory.
    const { workspace, sibling, memoryRoot } = fixture(() => [])
    const main = join(sibling, "main")
    const worktree = join(sibling, "main-wt")
    mkdirSync(main, { recursive: true })
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" })
    git(main, "init", "-q")
    git(main, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init")
    git(main, "worktree", "add", "-q", worktree)
    mkdirSync(join(workspace, "projects"), { recursive: true })
    symlinkSync(main, join(workspace, "projects", "main"))
    symlinkSync(worktree, join(workspace, "projects", "main-wt"))
    const mainId = resolveAutoIdentity(main, memoryRoot, "git").id
    const worktreeOwnId = resolveAutoIdentity(worktree, memoryRoot, "path").id
    for (const id of [mainId, worktreeOwnId])
      mkdirSync(join(memoryRoot, "agents", id, "repo"), { recursive: true })

    // when
    const gitMode = await createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot, autoIdentity: "git" }).forPath(
      join(worktree, "a.ts"),
    )
    const pathMode = await createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot, autoIdentity: "path" }).forPath(
      join(worktree, "a.ts"),
    )

    // then
    expect(gitMode?.identity.id).toBe(mainId)
    expect(pathMode?.identity.id).toBe(worktreeOwnId)
  })

  it("#given the session's own identity sits on a child path #when a file there is touched #then the bound identity is never returned", async () => {
    // given
    const { workspace, child, memoryRoot } = fixture(({ child }) => [child])
    const boundId = resolveMemoryIdentity("auto", child, memoryRoot).id
    const resolver = createProjectIdentityResolver({ sessionCwd: workspace, memoryRoot, boundId })

    // when / then
    expect(await resolver.forPath(join(child, "src", "index.ts"))).toBeUndefined()
  })
})
