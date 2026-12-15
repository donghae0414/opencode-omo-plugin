import { describe, expect, test } from "bun:test"
import { win32 } from "node:path"
import { resolveSegmentwise } from "../../src/memory/guard-path-resolution.ts"

describe("resolveSegmentwise resolves in the order open(2) does", () => {
  const directory = () => ({ isDirectory: () => true })

  test("a relative target is anchored at the working directory, not at the filesystem root", () => {
    const realpath = (path: string) => (path === "." ? "/base" : path)
    // Without the anchor the walk starts at "/" and names "/note.md", which is not the file the opener reaches.
    expect(resolveSegmentwise("note.md", { platform: "linux", realpath, lstat: directory })).toBe("/base/note.md")
  })

  describe("win32 missing remainders", () => {
    const root = "C:\\"
    const repo = "C:\\repo"
    const note = "C:\\repo\\note.md"
    const enoent = (path: string): never => {
      throw Object.assign(new Error(`missing: ${path}`), { code: "ENOENT" })
    }
    const exists = new Set([root, repo, note])
    const realpath = (path: string) => (exists.has(path) ? path : enoent(path))
    const lstat = (path: string) => (exists.has(path) ? { isDirectory: () => path !== note } : enoent(path))

    test("accepts dot-dot that collapses onto an existing file, as the Windows opener does", () => {
      expect(resolveSegmentwise(`${repo}\\missing\\..\\note.md`, { platform: "win32", realpath, lstat })).toBe(note)
    })

    test("a dot-dot in the existing prefix does not invalidate a plain missing suffix", () => {
      expect(resolveSegmentwise(`${repo}/..\\repo/new/note.md`, { platform: "win32", realpath, lstat })).toBe(
        "C:\\repo\\new\\note.md",
      )
    })

    test("keeps a plain missing remainder", () => {
      expect(resolveSegmentwise(`${repo}/new/note.md`, { platform: "win32", realpath, lstat })).toBe(
        "C:\\repo\\new\\note.md",
      )
    })
  })

  test("win32 refuses a missing remainder only when the caller needs an existing path", () => {
    const root = "C:\\"
    const enoent = (path: string): never => {
      throw Object.assign(new Error(`missing: ${path}`), { code: "ENOENT" })
    }
    const realpath = (path: string) => (path === root ? path : enoent(path))
    const lstat = (path: string) => (path === root ? directory() : enoent(path))
    const target = `${root}nope\\note.md`
    expect(resolveSegmentwise(target, { platform: "win32", realpath, lstat })).toBe(win32.resolve(target))
    expect(() => resolveSegmentwise(target, { platform: "win32", realpath, lstat, allowMissing: false })).toThrow(
      /unresolvable remainder/,
    )
  })
})

const pathErrorCode = (operation: () => unknown): unknown => {
  try {
    operation()
  } catch (error) {
    if (error instanceof Error && "code" in error) return error.code
  }
  return undefined
}

test("#given an empty path #when segment-wise resolution runs #then it throws ENOENT", () => {
  expect(pathErrorCode(() => resolveSegmentwise(""))).toBe("ENOENT")
})
