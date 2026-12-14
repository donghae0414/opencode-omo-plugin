import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TRANSIENT_DIRNAME } from "../../src/memory/transient-identity.ts"
import { TRANSIENT_IDENTITY_MAX_AGE_MS, TRANSIENT_RUN_MAX_AGE_MS, sweepTransientMemoryRuns } from "../../src/memory/transient-sweep.ts"
import { scheduleTransientSweepOnce } from "../../src/memory/transient-sweep-once.ts"

// omo 원본 omo-senpi `components/memory/transient-sweep.test.ts`, `transient-sweep-once.test.ts`(oh-my-openagent ceec5ecc4b)의
// 경우와 기대값을 옮겼다. 시각은 고정한 `now`와 파일 mtime으로 정한다.
const roots: string[] = []
const NOW = Date.parse("2026-09-10T12:00:00Z")

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function memoryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "memory-transient-sweep-"))
  roots.push(root)
  return join(root, "memory")
}

function write(path: string, content = "x"): void {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, content)
}

function ageTree(root: string, ms: number): void {
  const seconds = ms / 1000
  const stack = [root]
  while (stack.length > 0) {
    const current = stack.pop()
    if (current === undefined) continue
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const child = join(current, entry.name)
      if (entry.isDirectory()) stack.push(child)
      else utimesSync(child, seconds, seconds)
    }
    utimesSync(current, seconds, seconds)
  }
}

function transientRun(root: string, token: string, identity: string): string {
  const runRoot = join(root, TRANSIENT_DIRNAME, token)
  write(join(runRoot, "agents", identity, "runtime", "locks", "memory-write.lock"), "{}\n")
  return runRoot
}

function identityDir(root: string, identity: string, options: { readonly repo?: boolean } = {}): string {
  const identityRoot = join(root, "agents", identity)
  write(join(identityRoot, "runtime", "locks", "memory-write.lock"), "{}\n")
  if (options.repo === true) write(join(identityRoot, "repo", "system", "persona.md"), `${identity} memory`)
  return identityRoot
}

const sweep = (root: string, overrides: Record<string, unknown> = {}) =>
  sweepTransientMemoryRuns({ memoryRoot: root, now: () => NOW, isProcessAlive: () => false, ...overrides })

describe("transient memory sweep", () => {
  test("reclaims a transient run root abandoned by an abnormal exit", async () => {
    const root = memoryRoot()
    const abandoned = transientRun(root, "aaa-4242-zz", "project-1")
    ageTree(abandoned, NOW - TRANSIENT_RUN_MAX_AGE_MS - 60_000)
    const result = await sweep(root)
    expect(existsSync(abandoned)).toBe(false)
    expect(result.removedRuns).toBe(1)
  })

  test("keeps a transient run root younger than the retention window", async () => {
    const root = memoryRoot()
    const live = transientRun(root, "bbb-4242-zz", "project-1")
    ageTree(live, NOW - 60_000)
    expect((await sweep(root)).removedRuns).toBe(0)
    expect(existsSync(live)).toBe(true)
  })

  test("keeps an old transient run root whose owning process is still alive", async () => {
    const root = memoryRoot()
    const owned = transientRun(root, "ccc-4242-zz", "project-1")
    ageTree(owned, NOW - TRANSIENT_RUN_MAX_AGE_MS - 60_000)
    expect((await sweep(root, { isProcessAlive: (pid: number) => pid === 4242 })).removedRuns).toBe(0)
    expect(existsSync(owned)).toBe(true)
  })

  test("keeps an old transient run whose only fresh write is a leaf", async () => {
    const root = memoryRoot()
    const active = transientRun(root, "eee-4242-zz", "project-1")
    ageTree(active, NOW - TRANSIENT_RUN_MAX_AGE_MS - 60_000)
    const leaf = join(active, "agents", "project-1", "runtime", "locks", "memory-write.lock")
    utimesSync(leaf, (NOW - 60_000) / 1000, (NOW - 60_000) / 1000)
    expect((await sweep(root)).removedRuns).toBe(0)
    expect(existsSync(active)).toBe(true)
  })

  test("promotes an abandoned transient run that persisted memory instead of deleting it", async () => {
    const root = memoryRoot()
    const crashed = transientRun(root, "ddd-4242-zz", "project-1")
    write(join(crashed, "agents", "project-1", "repo", "system", "persona.md"), "rescued memory")
    ageTree(crashed, NOW - TRANSIENT_RUN_MAX_AGE_MS - 60_000)
    const result = await sweep(root)
    expect(readFileSync(join(root, "agents", "project-1", "repo", "system", "persona.md"), "utf8")).toBe("rescued memory")
    expect(existsSync(crashed)).toBe(false)
    expect(result.promoted).toBe(1)
  })

  test("never overwrites an existing durable identity and reports the stranded run once", async () => {
    const root = memoryRoot()
    const crashed = transientRun(root, "fff-4242-zz", "project-1")
    write(join(crashed, "agents", "project-1", "repo", "system", "persona.md"), "transient memory")
    identityDir(root, "project-1", { repo: true })
    ageTree(root, NOW - TRANSIENT_RUN_MAX_AGE_MS - 60_000)
    const warnings: string[] = []
    const result = await sweep(root, { warn: (message: string) => warnings.push(message) })
    await sweep(root, { warn: (message: string) => warnings.push(message) })
    expect(readFileSync(join(root, "agents", "project-1", "repo", "system", "persona.md"), "utf8")).toBe("project-1 memory")
    expect(readFileSync(join(crashed, "agents", "project-1", "repo", "system", "persona.md"), "utf8")).toBe("transient memory")
    expect(result.stranded).toBe(1)
    expect(warnings).toEqual(["omo-senpi memory transient run holds memory a durable identity already owns"])
  })

  test("reclaims only the repo-less identity among equally old agents", async () => {
    const root = memoryRoot()
    const durable = identityDir(root, "durable-1", { repo: true })
    const transient = identityDir(root, "transient-1")
    ageTree(join(root, "agents"), NOW - TRANSIENT_IDENTITY_MAX_AGE_MS - 60_000)
    const result = await sweep(root)
    expect(existsSync(transient)).toBe(false)
    expect(readFileSync(join(durable, "repo", "system", "persona.md"), "utf8")).toBe("durable-1 memory")
    expect({ removedIdentities: result.removedIdentities, kept: result.kept }).toEqual({ removedIdentities: 1, kept: 1 })
  })

  test("keeps a repo-less identity younger than the retention window", async () => {
    const root = memoryRoot()
    const fresh = identityDir(root, "fresh-1")
    ageTree(fresh, NOW - 60_000)
    expect((await sweep(root)).removedIdentities).toBe(0)
    expect(existsSync(fresh)).toBe(true)
  })

  test("reports zeros and creates nothing without a memory root", async () => {
    const root = memoryRoot()
    expect(await sweep(root)).toEqual({ removedRuns: 0, removedIdentities: 0, promoted: 0, stranded: 0, kept: 0 })
    expect(existsSync(root)).toBe(false)
  })
})

describe("one transient sweep per memory root", () => {
  test("a second registration on the same root holds the claim and a cancel before start skips the sweep", () => {
    const root = memoryRoot()
    const started: string[] = []
    const first = scheduleTransientSweepOnce({ memoryRoot: root, deferMs: 60_000, start: () => started.push("first") })
    const second = scheduleTransientSweepOnce({ memoryRoot: root, deferMs: 60_000, start: () => started.push("second") })
    expect(first).toBeDefined()
    expect(second).toBeUndefined()
    first?.cancel()
    const third = scheduleTransientSweepOnce({ memoryRoot: root, deferMs: 60_000, start: () => started.push("third") })
    expect(third).toBeUndefined()
    expect(started).toEqual([])
  })

  test("a claim older than the run retention re-arms the sweep", () => {
    const root = memoryRoot()
    const first = scheduleTransientSweepOnce({ memoryRoot: root, deferMs: 60_000, now: () => NOW, start: () => {} })
    const later = scheduleTransientSweepOnce({ memoryRoot: root, deferMs: 60_000, now: () => NOW + TRANSIENT_RUN_MAX_AGE_MS, start: () => {} })
    expect(first).toBeDefined()
    expect(later).toBeDefined()
    later?.cancel()
  })
})
