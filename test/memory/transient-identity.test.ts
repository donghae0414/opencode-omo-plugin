import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { internalSessionMetadata } from "../../src/internal-session"
import { buildIdentityPaths, type MemoryIdentityPaths } from "../../src/memory/core/identity/layout"
import {
  TRANSIENT_DIRNAME,
  finalizeIdentityRun,
  isDurableIdentityRoot,
  isOneShotSession,
  resolveIdentityRunPaths,
} from "../../src/memory/transient-identity.ts"

// omo 원본 omo-senpi `components/memory/transient-identity.test.ts`(oh-my-openagent ceec5ecc4b)의 경우를 옮겼다. 일회성 판정만
// opencode 세션 정보(`parentID`)로 바꾸었다(오너 결정 B2-Q1).
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const IDENTITY = "project-deadbeef"

function memoryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "memory-transient-identity-"))
  roots.push(root)
  return join(root, "memory")
}

function seedRepo(paths: MemoryIdentityPaths, content = "persona"): void {
  mkdirSync(join(paths.repo, "system"), { recursive: true })
  writeFileSync(join(paths.repo, "system", "persona.md"), content)
}

const transientRun = (root: string) =>
  resolveIdentityRunPaths({ identity: IDENTITY, identityPaths: buildIdentityPaths(root, IDENTITY), memoryRoot: root, oneShot: true, runToken: () => "token-1" })

describe("transient memory identity runs", () => {
  test("a one-shot run whose identity owns no repo lives under a transient run root and creates nothing", () => {
    const root = memoryRoot()
    const run = transientRun(root)
    expect(run.transientRunRoot).toBe(join(root, TRANSIENT_DIRNAME, "token-1"))
    expect(run.paths.root).toBe(join(root, TRANSIENT_DIRNAME, "token-1", "agents", IDENTITY))
    expect(run.paths.repo.startsWith(join(root, TRANSIENT_DIRNAME))).toBe(true)
    expect(run.durableRoot).toBe(join(root, "agents", IDENTITY))
    expect(existsSync(root)).toBe(false)
  })

  test("a one-shot run of an identity that already owns a repo uses the durable paths", () => {
    const root = memoryRoot()
    const paths = buildIdentityPaths(root, IDENTITY)
    seedRepo(paths)
    const run = resolveIdentityRunPaths({ identity: IDENTITY, identityPaths: paths, memoryRoot: root, oneShot: true, runToken: () => "token-1" })
    expect(run.transientRunRoot).toBeUndefined()
    expect(run.paths).toEqual(paths)
    expect(run.durableRoot).toBe(paths.root)
  })

  test("an interactive run uses the durable paths even without a repo", () => {
    const root = memoryRoot()
    const paths = buildIdentityPaths(root, IDENTITY)
    const run = resolveIdentityRunPaths({ identity: IDENTITY, identityPaths: paths, memoryRoot: root, oneShot: false, runToken: () => "token-1" })
    expect(run.transientRunRoot).toBeUndefined()
    expect(run.paths).toEqual(paths)
  })

  test("finalizing a transient run that persisted no memory removes the run root and never creates the agents root", async () => {
    const root = memoryRoot()
    const run = transientRun(root)
    mkdirSync(run.paths.locks, { recursive: true })
    writeFileSync(join(run.paths.locks, "memory-write.lock"), "{}")
    expect(await finalizeIdentityRun({ run })).toBe("removed")
    expect(existsSync(join(root, TRANSIENT_DIRNAME, "token-1"))).toBe(false)
    expect(existsSync(join(root, "agents"))).toBe(false)
  })

  test("finalizing a transient run that never wrote reports removed and creates nothing", async () => {
    const root = memoryRoot()
    expect(await finalizeIdentityRun({ run: transientRun(root) })).toBe("removed")
    expect(existsSync(root)).toBe(false)
  })

  test("finalizing a transient run that persisted memory keeps the tree for the sweep", async () => {
    const root = memoryRoot()
    const run = transientRun(root)
    seedRepo(run.paths, "persisted persona")
    expect(await finalizeIdentityRun({ run })).toBe("kept")
    expect(readFileSync(join(run.paths.repo, "system", "persona.md"), "utf8")).toBe("persisted persona")
    expect(existsSync(join(root, "agents"))).toBe(false)
  })

  test("finalizing a durable run does no filesystem work", async () => {
    const root = memoryRoot()
    const paths = buildIdentityPaths(root, IDENTITY)
    seedRepo(paths)
    const run = resolveIdentityRunPaths({ identity: IDENTITY, identityPaths: paths, memoryRoot: root, oneShot: true })
    expect(await finalizeIdentityRun({ run })).toBe("durable")
    expect(existsSync(join(paths.repo, "system", "persona.md"))).toBe(true)
  })

  test("only the identity root that owns repo/ is durable", () => {
    const root = memoryRoot()
    const durable = buildIdentityPaths(root, IDENTITY)
    seedRepo(durable)
    const runtimeOnly = buildIdentityPaths(root, "runtime-only")
    mkdirSync(runtimeOnly.locks, { recursive: true })
    expect(isDurableIdentityRoot(durable.root)).toBe(true)
    expect(isDurableIdentityRoot(runtimeOnly.root)).toBe(false)
  })

  test("only a session with a parent session or an internal work session is one-shot", () => {
    expect(isOneShotSession({ parentID: "ses_parent" })).toBe(true)
    expect(isOneShotSession({ metadata: internalSessionMetadata("memory-facts") })).toBe(true)
    expect(isOneShotSession({ metadata: { other: "value" } })).toBe(false)
    expect(isOneShotSession({ parentID: undefined })).toBe(false)
    expect(isOneShotSession({})).toBe(false)
  })
})
