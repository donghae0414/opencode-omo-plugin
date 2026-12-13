import { describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { userHomeDir } from "../../../../src/memory/core/identity/home-directory"
import { join, resolve } from "node:path"
import { AGENTS_DIRNAME } from "../../../../src/memory/core/identity/layout"
import { resolveMemoryIdentity } from "../../../../src/memory/core/identity/resolve"

const ROOT = join(tmpdir(), "qa-memory-root")

function expectedHash(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex").slice(0, 8)
}

describe("resolveMemoryIdentity auto mode", () => {
  it("#given the same cwd #when resolved repeatedly #then the id is deterministic", () => {
    // given
    const cwd = "/repo/alpha"
    // when
    const first = resolveMemoryIdentity("auto", cwd, ROOT)
    const second = resolveMemoryIdentity("auto", cwd, ROOT)
    const fromUndefined = resolveMemoryIdentity(undefined, cwd, ROOT)
    const fromEmpty = resolveMemoryIdentity("", cwd, ROOT)
    const fromBlank = resolveMemoryIdentity("   ", cwd, ROOT)
    // then
    expect(second.id).toBe(first.id)
    expect(second.paths).toEqual(first.paths)
    expect(fromUndefined.id).toBe(first.id)
    expect(fromEmpty.id).toBe(first.id)
    expect(fromBlank.id).toBe(first.id)
  })

  it("#given two projects with the same basename #when resolved #then slugs match but ids differ", () => {
    // given / when
    const one = resolveMemoryIdentity("auto", "/repo/alpha", ROOT)
    const two = resolveMemoryIdentity("auto", "/other/alpha", ROOT)
    // then
    expect(one.safeSlug).toBe("alpha")
    expect(two.safeSlug).toBe("alpha")
    expect(one.id).not.toBe(two.id)
  })

  it("#given cwd spelling variants #when resolved #then normalization yields the same id", () => {
    // given / when
    const clean = resolveMemoryIdentity("auto", "/repo/alpha", ROOT)
    const trailing = resolveMemoryIdentity("auto", "/repo/alpha/", ROOT)
    const dotted = resolveMemoryIdentity("auto", "/repo/./alpha", ROOT)
    // then
    expect(trailing.id).toBe(clean.id)
    expect(dotted.id).toBe(clean.id)
  })

  it("#given a project path #when resolved #then the id is basename slug plus sha256-8 of the full path", () => {
    // given
    const cwd = "/x/My Proj"
    // when
    const identity = resolveMemoryIdentity("auto", cwd, ROOT)
    // then
    expect(identity.safeSlug).toBe("my-proj")
    expect(identity.id).toBe(`my-proj-${expectedHash(resolve(cwd))}`)
  })

  it("#given no memory root argument #when resolved #then paths live under ~/.opencode-omo/memory/agents/<id>", () => {
    // given / when
    const identity = resolveMemoryIdentity("auto", "/repo/alpha")
    // then
    const expectedRoot = join(userHomeDir(), ".opencode-omo", "memory", AGENTS_DIRNAME, identity.id)
    expect(identity.paths.root).toBe(expectedRoot)
    expect(identity.paths.repo).toBe(join(expectedRoot, "repo"))
  })
})

describe("resolveMemoryIdentity explicit mode", () => {
  it("#given explicit id 'backend-lead' #when resolved #then the dir is agents/backend-lead-<hash>", () => {
    // given / when
    const identity = resolveMemoryIdentity("backend-lead", "/repo/alpha")
    // then
    const expectedId = `backend-lead-${expectedHash("backend-lead")}`
    expect(identity.safeSlug).toBe("backend-lead")
    expect(identity.id).toBe(expectedId)
    expect(identity.paths.root).toBe(join(userHomeDir(), ".opencode-omo", "memory", AGENTS_DIRNAME, expectedId))
  })

  it("#given an explicit id with surrounding whitespace #when resolved #then it matches the trimmed form", () => {
    // given / when
    const padded = resolveMemoryIdentity("  backend-lead  ", "/repo/alpha", ROOT)
    const plain = resolveMemoryIdentity("backend-lead", "/repo/alpha", ROOT)
    // then
    expect(padded.id).toBe(plain.id)
  })

  it("#given the exact keyword 'auto' #when compared with 'Auto' #then only lowercase triggers auto mode", () => {
    // given / when
    const keyword = resolveMemoryIdentity("auto", "/repo/alpha", ROOT)
    const named = resolveMemoryIdentity("Auto", "/repo/alpha", ROOT)
    // then
    expect(keyword.id).toBe(`alpha-${expectedHash(resolve("/repo/alpha"))}`)
    expect(named.safeSlug).toBe("auto")
    expect(named.id).toBe(`auto-${expectedHash("Auto")}`)
    expect(named.id).not.toBe(keyword.id)
  })
})

describe("resolveMemoryIdentity memory root", () => {
  it("#given a memory root argument #when resolved #then paths honor it and sanitization still applies", () => {
    // given (tmpdir() is absolute on every platform, so "verbatim" holds on Windows too)
    const memoryRoot = join(tmpdir(), "qa-memory-home")
    // when
    const identity = resolveMemoryIdentity("../evil", "/repo/alpha", memoryRoot)
    // then
    expect(identity.paths.root).toBe(join(memoryRoot, AGENTS_DIRNAME, `evil-${expectedHash("../evil")}`))
    expect(identity.paths.repo).toBe(join(identity.paths.root, "repo"))
    expect(identity.paths.pushQueue).toBe(join(identity.paths.root, "runtime", "push-queue"))
  })
})

describe("resolveMemoryIdentity input guards", () => {
  it("#given an empty cwd #when resolved #then it throws a TypeError", () => {
    // given / when / then
    expect(() => resolveMemoryIdentity("auto", "", ROOT)).toThrow(TypeError)
    expect(() => resolveMemoryIdentity("auto", "   ", ROOT)).toThrow(TypeError)
  })
})
