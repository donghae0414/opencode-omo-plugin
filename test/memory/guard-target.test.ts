import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { Error as ToolError } from "@opencode/plugin/promise/tool"
import * as fs from "../../src/memory/core/fs/resilient"
import { buildIdentityPaths } from "../../src/memory/core/identity/layout"
import { createMemoryGuard } from "../../src/memory/guard.ts"
import { resolveIdentityRunPaths } from "../../src/memory/transient-identity.ts"
import type { MemorySession } from "../../src/memory/sessions.ts"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "memory-guard-target-")))
  roots.push(root)
  const memoryRoot = join(root, "memory")
  const workspace = join(root, "work")
  mkdirSync(workspace)
  const identity = "own"
  const run = resolveIdentityRunPaths({ identity, identityPaths: buildIdentityPaths(memoryRoot, identity), memoryRoot, oneShot: false })
  const session: MemorySession = { identity, paths: run.paths, durableRoot: run.durableRoot, run, observedVersions: new Map(), observedAliases: new Map(), projectScope: { memoryRoot, autoIdentity: "path" } }
  const ownRepo = session.paths.repo
  const foreignRepo = buildIdentityPaths(memoryRoot, "foreign").repo
  for (const repo of [ownRepo, foreignRepo]) {
    const file = join(repo, "system", "persona.md")
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, "fixture")
  }
  const guard = createMemoryGuard({ sessions: { get: async () => session }, directory: workspace, memoryRoot, log: () => {} })
  return {
    workspace,
    ownRepo,
    foreignRepo,
    dispatch: (tool: string, path: string) =>
      guard.before({ tool, sessionID: "session", id: "call", input: { path }, info: { name: tool } }),
  }
}

async function expectDenied(setup: ReturnType<typeof fixture>, tool: string, path: string): Promise<void> {
  const call = setup.dispatch(tool, path)
  await expect(call).rejects.toBeInstanceOf(ToolError)
  await expect(call).rejects.toThrow(`cross-identity memory access denied: ${tool} to ${path} belongs to another memory identity`)
}

const linkType = process.platform === "win32" ? "junction" : "dir"

test("#given dot-dot after a link in own memory #when an external read opens the raw relative path #then foreign memory is blocked", async () => {
  const setup = fixture()
  const subdir = join(setup.foreignRepo, "subdir")
  mkdirSync(subdir)
  symlinkSync(subdir, join(setup.ownRepo, "jump"), linkType)
  const raw = relative(setup.workspace, setup.ownRepo) + "/jump/../system/persona.md"

  if (process.platform === "win32") await expect(setup.dispatch("vendor_read", raw)).resolves.toBeUndefined()
  else await expectDenied(setup, "vendor_read", raw)
})

describe("memory guard never resolves a macOS automount trigger (#11545)", () => {
  test.skipIf(process.platform === "win32")("#given an unrelated automount path with dot-dot #when an external tool opens it #then it is allowed without probing the mount", async () => {
    const setup = fixture()
    const platform = Object.getOwnPropertyDescriptor(process, "platform")
    const touched: string[] = []
    const spy = spyOn(fs.realpathSync, "native").mockImplementation(new Proxy(fs.realpathSync.native, {
      apply(target, receiver, args) {
        const path = String(args[0])
        if (path === "/net" || path.startsWith("/net/")) {
          touched.push(path)
          throw new Error(`AUTOMOUNT_TRAP ${path}`)
        }
        return Reflect.apply(target, receiver, args)
      },
    }))
    try {
      Object.defineProperty(process, "platform", { value: "darwin", configurable: true })
      await expect(setup.dispatch("vendor_read", "/net/host/share/../note.md")).resolves.toBeUndefined()
      expect(touched).toEqual([])
    } finally {
      if (platform !== undefined) Object.defineProperty(process, "platform", platform)
      spy.mockRestore()
    }
  })
})

// Cross-identity guard contract rows (security), not bug regressions: dev's guard reaches the same verdicts. They pin
// that the segment-wise walk neither widens the guard (the link row) nor blocks an unrelated path (this row).
test("#given an unrelated path with an unresolved segment and dot-dot #when an external tool opens it #then the memory guard does not block it", async () => {
  const setup = fixture()
  const path = `${setup.workspace}/missing/../note.md`
  await expect(setup.dispatch("vendor_read", path)).resolves.toBeUndefined()
})

test("#given a link out of own memory, an unresolvable segment and dot-dot #when the raw relative path is opened #then it is denied", async () => {
  const setup = fixture()
  const subdir = join(setup.foreignRepo, "subdir")
  mkdirSync(subdir)
  symlinkSync(subdir, join(setup.ownRepo, "link-to-other"), linkType)
  const raw = relative(setup.workspace, setup.ownRepo) + "/link-to-other/missing/../system/persona.md"

  // Unlike the jump/../ row above, collapsing the dot segments on Windows still leaves link-to-other
  // pointing into the other identity, so both platforms reach the same verdict.
  await expectDenied(setup, "vendor_read", raw)
})

test.skipIf(process.platform === "win32")(
  "#given a link out of own memory and a missing remainder with empty or dot segments #when the raw path is opened #then it is denied",
  async () => {
    const setup = fixture()
    symlinkSync(setup.foreignRepo, join(setup.ownRepo, "link-to-other"), "dir")

    for (const remainder of ["newdir//x.md", "newdir/./x.md"]) {
      const raw = `${setup.ownRepo}/link-to-other/${remainder}`
      await expectDenied(setup, "vendor_write", raw)
    }
  },
)

// LEAD read of #11925: an unresolved traversal inside a memory area is not provably the caller's own. Here the lexical
// form lies in the own repo and no link is involved, so only that rule (not the canonical-prefix one) can deny it.
// Windows openers collapse `..` before lookup, so there the path opens the own repo's own file and is allowed.
test("#given a missing segment and dot-dot inside the own memory area #when an external tool opens it #then POSIX denies it and Windows opens the own file", async () => {
  const setup = fixture()
  const raw = `${setup.ownRepo}/missing/../system/persona.md`

  for (const tool of ["vendor_read", "vendor_write"]) {
    if (process.platform === "win32") await expect(setup.dispatch(tool, raw)).resolves.toBeUndefined()
    else await expectDenied(setup, tool, raw)
  }
})

// The case from the LEAD read of #11925: a relative path through a workspace link into another identity, a missing segment
// and `..` cannot be canonicalized, and its lexical form lies outside every memory area. The existing prefix still
// resolves into foreign memory, so the call is denied, as dev denied it.
test("#given an outside link into foreign memory, a missing segment and dot-dot #when an external tool opens the relative path #then it is denied", async () => {
  const setup = fixture()
  symlinkSync(join(setup.foreignRepo, "system"), join(setup.workspace, "foreign-link"), linkType)

  for (const tool of ["vendor_read", "vendor_write"]) {
    await expectDenied(setup, tool, "foreign-link/missing/../persona.md")
  }
})
