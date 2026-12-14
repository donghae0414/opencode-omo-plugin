import { describe, expect, test } from "bun:test"
import { posix, win32 } from "node:path"
import { isWithin, scanForeignRoots } from "../../src/memory/guard-foreign-roots.ts"

// omo 원본 omo-senpi `components/memory/guard-foreign-roots.test.ts`(oh-my-openagent ceec5ecc4b)의 경우와 기대값을 그대로 옮겼다.
// 목록은 가짜이다. 판정은 경로를 풀지 않으므로 guard가 넘긴 자기 루트에 대한 문자열 판정만 본다.
const MEMORY = "C:\\Users\\Bear\\.omo\\memory"
const AGENTS = `${MEMORY}\\agents`
const TRANSIENT = `${MEMORY}\\transient-runs`

type FakeEntry = string | { readonly name: string; readonly isFile: boolean }

function listing(
  entries: Record<string, readonly FakeEntry[] | NodeJS.ErrnoException>,
): (dir: string) => readonly { readonly name: string; readonly isFile: boolean }[] {
  return (dir) => {
    const value = entries[dir]
    if (value === undefined) throw Object.assign(new Error(`ENOENT: ${dir}`), { code: "ENOENT" })
    if (value instanceof Error) throw value
    return value.map((entry) => (typeof entry === "string" ? { name: entry, isFile: false } : entry))
  }
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

describe("scanForeignRoots under win32 path forms", () => {
  test.each([
    ["backslash own root", `${AGENTS}\\global`],
    ["lower-cased own root", "c:\\users\\bear\\.omo\\memory\\agents\\global"],
    ["forward-slash own root", "C:/Users/Bear/.omo/memory/agents/global"],
    ["trailing-separator own root", `${AGENTS}\\global\\`],
  ])("a single identity with a %s is clear", (_label, ownRoot) => {
    expect(scanForeignRoots([AGENTS, TRANSIENT], [ownRoot], listing({ [AGENTS]: ["Global"] }), win32)).toEqual({ kind: "clear" })
  })

  test("a second identity beside the own one reports the agents area without naming the identity", () => {
    const scan = scanForeignRoots([AGENTS, TRANSIENT], [`${AGENTS}\\global`], listing({ [AGENTS]: ["global", "other"] }), win32)
    expect(scan).toEqual({ kind: "foreign", area: AGENTS })
  })

  test("regular files beside the own identity are not identities", () => {
    const scan = scanForeignRoots(
      [AGENTS, TRANSIENT],
      [`${AGENTS}\\global`],
      listing({ [AGENTS]: ["global", { name: "desktop.ini", isFile: true }], [TRANSIENT]: [{ name: "Thumbs.db", isFile: true }] }),
      win32,
    )
    expect(scan).toEqual({ kind: "clear" })
  })

  test("an entry that differs from the own root only by case is foreign under posix rules", () => {
    expect(scanForeignRoots(["/m/agents"], ["/m/agents/global"], listing({ "/m/agents": ["Global"] }), posix)).toEqual({ kind: "foreign", area: "/m/agents" })
  })

  test("a second identity under the run's own token makes the token's agents area foreign", () => {
    const tokenAgents = `${TRANSIENT}\\tok-1\\agents`
    const scan = scanForeignRoots(
      [tokenAgents, AGENTS, TRANSIENT],
      [`${tokenAgents}\\global`],
      listing({ [TRANSIENT]: ["tok-1"], [tokenAgents]: ["global", "other"] }),
      win32,
    )
    expect(scan).toEqual({ kind: "foreign", area: tokenAgents })
  })

  test("only the run's own token under transient-runs counts as own", () => {
    const tokenAgents = `${TRANSIENT}\\tok-1\\agents`
    const scan = scanForeignRoots([tokenAgents, AGENTS, TRANSIENT], [`${tokenAgents}\\global`], listing({ [TRANSIENT]: ["tok-1"], [tokenAgents]: ["global"] }), win32)
    expect(scan).toEqual({ kind: "clear" })
  })

  test.each(["EACCES", "EPERM", "ENOTDIR", "ELOOP"])("an area whose listing fails with %s is reported unlisted", (code) => {
    expect(scanForeignRoots([AGENTS, TRANSIENT], [`${AGENTS}\\global`], listing({ [AGENTS]: ["global"], [TRANSIENT]: errno(code) }), win32)).toEqual({
      kind: "unlisted",
      area: TRANSIENT,
    })
    expect(scanForeignRoots([AGENTS, TRANSIENT], [`${AGENTS}\\global`], listing({ [AGENTS]: errno(code) }), win32)).toEqual({ kind: "unlisted", area: AGENTS })
  })
})

describe("isWithin under win32 path forms", () => {
  test.each([
    ["C:\\Users\\Bear\\.omo", true],
    ["c:\\users\\bear\\.omo", true],
    ["C:/Users/Bear/.omo/memory", true],
    ["C:\\Users\\Bear\\.omo\\memory\\", true],
    ["C:\\Users/Bear\\.omo/memory", true],
    ["C:\\Users\\Bear\\.omo\\memory\\agents2", false],
    ["C:\\Users\\Bear\\.omo\\agent", false],
    ["D:\\Users\\Bear\\.omo", false],
  ] as const)("candidate %s as an ancestor of the agents area is %p", (candidate, expected) => {
    expect(isWithin(candidate, AGENTS, win32)).toBe(expected)
  })
})
