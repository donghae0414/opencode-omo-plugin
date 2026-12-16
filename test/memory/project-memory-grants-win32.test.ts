// omo 원본 omo-senpi `components/memory/project-memory-grants-win32.test.ts`(oh-my-openagent 12aa4f6e90)를 옮겼다.
// 바꾼 점: 문맥 객체는 플러그인의 `identityContext`로 만든다.
import { describe, expect, test } from "bun:test"
import { win32 } from "node:path"

import { identityContext } from "../../src/memory/context"
import { buildIdentityPaths } from "../../src/memory/core/identity/layout"
import { grantProjectMemoryRead, isGrantedProjectMemoryRead } from "../../src/memory/project-memory-grants.ts"

const shortRepo = String.raw`C:\Users\RUNNER~1\memory\agents\project-a\repo`

function context() {
  const paths = buildIdentityPaths("/memory", "own")
  return identityContext({ identity: "own", paths, durableRoot: paths.root })
}

// Windows' legacy sync lookup can preserve 8.3 names; promises.realpath and
// realpathSync.native use the native lookup that expands them.
function native(path: string): string {
  if (win32.basename(path) === "missing.md") throw Object.assign(new Error("missing"), { code: "ENOENT" })
  return win32.normalize(path).replace(/\\RUNNER~1\\/i, "\\runneradmin\\")
}
// The fake volume answers lstat too: the missing-note walk checks that its ancestor is a directory
// on the same filesystem realpath resolved, and these paths exist on no real disk.
function nativeLstat(path: string): { isDirectory(): boolean } {
  const resolved = native(path)
  return { isDirectory: () => win32.extname(resolved) === "" }
}
const windows = { realpath: native, lstat: nativeLstat, platform: "win32" as const }

describe("project memory grant Windows canonical paths", () => {
  for (const target of [
    win32.join(shortRepo, "reference", "deploy.md"),
    "c:/users/RUNNER~1/memory/agents/PROJECT-A/repo/reference/deploy.md",
    "c:/USERS/runneradmin/memory/agents/PROJECT-A/repo\\reference/deploy.md",
    win32.join(shortRepo, "reference", "missing.md"),
  ]) {
    test(`#given a native canonical grant #when reading ${target} #then the note is granted`, async () => {
      const own = context()
      await grantProjectMemoryRead(own, shortRepo, { realPath: async (path) => native(path) })

      const granted = isGrantedProjectMemoryRead(own, target, windows)

      expect(granted).toBe(true)
    })
  }

  for (const target of [
    win32.join(shortRepo, "..", "..", "project-b", "repo", "reference", "deploy.md"),
    `${shortRepo}-other\\reference\\deploy.md`,
    shortRepo,
    win32.join(shortRepo, ".GIT", "config"),
    win32.join(shortRepo, "System", "persona.md"),
    String.raw`D:\Users\runneradmin\memory\agents\project-a\repo\reference\deploy.md`,
  ]) {
    test(`#given a project A grant #when reading ${target} #then access is not granted`, async () => {
      const own = context()
      await grantProjectMemoryRead(own, shortRepo, { realPath: async (path) => native(path) })

      const granted = isGrantedProjectMemoryRead(own, target, windows)

      expect(granted).toBe(false)
    })
  }

  test("#given a POSIX grant #when path case differs #then it remains distinct", async () => {
    const own = context()
    await grantProjectMemoryRead(own, "/memory/project-a/repo", { realPath: async (path) => path })

    const granted = isGrantedProjectMemoryRead(own, "/memory/PROJECT-A/repo/reference/deploy.md", {
      realpath: (path) => path,
      platform: "linux",
    })

    expect(granted).toBe(false)
  })
})
