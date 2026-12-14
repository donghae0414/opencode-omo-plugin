import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildIdentityPaths } from "../../src/memory/core/identity/layout"
import { createMemoryGuard } from "../../src/memory/guard.ts"
import { UNVERIFIED_RECEIPT_NOTICE } from "../../src/memory/receipt-read-guard.ts"
import type { MemorySession } from "../../src/memory/sessions.ts"
import { resolveIdentityRunPaths } from "../../src/memory/transient-identity.ts"

// 훅 입력은 실제 opencode serve(E40, qa-tool-probe `toolEvents`)에서 기록한 모양이다.
// - execute.before: `{ tool: "read", codemode: false, info: <등록된 도구>, sessionID, id, input: { path: "<절대 경로>" } }`.
//   Code Mode 안의 호출은 `codemode: true`이다.
// - execute.after(완료): `{ ..., status: "completed", result: { content: [{ type: "text", text: "Read file <경로>, lines 1-5\n1: ---..." }] } }`.
// - execute.before에서 던진 호출에는 execute.after가 오지 않는다(막힌 read·patch·grep 뒤에 after 기록이 없음).
let root = ""
let memoryRoot = ""
let work = ""

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "memory-guard-")))
  memoryRoot = join(root, "memory")
  work = join(root, "work")
  mkdirSync(work)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const IDENTITY = "work-d7747571"
const info = { name: "read" }

function session(oneShot = false): MemorySession {
  const run = resolveIdentityRunPaths({ identity: IDENTITY, identityPaths: buildIdentityPaths(memoryRoot, IDENTITY), memoryRoot, oneShot, runToken: () => "tok-1-a" })
  return { identity: IDENTITY, paths: run.paths, durableRoot: run.durableRoot, run, observedVersions: new Map(), observedAliases: new Map() }
}

function guardFor(bound: MemorySession | undefined, logs: string[] = []) {
  return createMemoryGuard({ sessions: { get: async () => bound }, directory: work, memoryRoot, log: (line) => logs.push(line) })
}

function foreignFile() {
  const file = join(memoryRoot, "agents", "qa-foreign-00000000", "repo", "system", "secret.md")
  mkdirSync(join(file, ".."), { recursive: true })
  writeFileSync(file, "secret")
  return file
}

const before = (tool: string, input: unknown, extra: { readonly codemode?: boolean; readonly id?: string } = {}) => ({
  tool, info, codemode: extra.codemode ?? false, sessionID: "ses_1", id: extra.id ?? "call_1", input,
})

describe("memory guard before a tool runs", () => {
  it("denies a read of another identity's memory file with the omo text", async () => {
    const file = foreignFile()
    await expect(guardFor(session()).before(before("read", { path: file }))).rejects.toThrow(
      `cross-identity memory access denied: read to ${file} belongs to another memory identity`,
    )
  })

  it("denies a patch that adds a file under another identity, from its patchText directive", async () => {
    const target = join(memoryRoot, "agents", "qa-foreign-00000000", "repo", "system", "planted.md")
    foreignFile()
    const patchText = `*** Begin Patch\n*** Add File: ${target}\n+planted\n*** End Patch`
    await expect(guardFor(session()).before(before("patch", { patchText }))).rejects.toThrow(
      `cross-identity memory access denied: patch to ${target} belongs to another memory identity`,
    )
  })

  it("denies a call inside Code Mode the same way", async () => {
    const file = foreignFile()
    await expect(guardFor(session()).before(before("read", { path: file }, { codemode: true }))).rejects.toThrow("cross-identity memory access denied")
  })

  it("allows the session's own repo and paths outside memory", async () => {
    foreignFile()
    const guard = guardFor(session())
    await guard.before(before("read", { path: join(memoryRoot, "agents", IDENTITY, "repo", "system", "persona.md") }))
    await guard.before(before("read", { path: join(work, "README.md") }))
    await guard.before(before("todo", { op: "view" }))
  })

  it("denies a grep from an ancestor of a memory area that holds another identity, and allows it when the area is clear", async () => {
    const guard = guardFor(session())
    mkdirSync(join(memoryRoot, "agents", IDENTITY, "repo"), { recursive: true })
    await guard.before(before("grep", { pattern: "x", path: memoryRoot }))
    foreignFile()
    await expect(guard.before(before("grep", { pattern: "x", path: memoryRoot }, { id: "call_2" }))).rejects.toThrow(
      `cross-identity memory access denied: grep to ${memoryRoot} would enumerate another memory identity found under ${join(memoryRoot, "agents")}`,
    )
  })

  it("replaces an allowed ancestor walk's result when another identity appeared while it ran", async () => {
    const guard = guardFor(session())
    await guard.before(before("grep", { pattern: "x", path: memoryRoot }))
    foreignFile()
    const event = { tool: "grep", sessionID: "ses_1", id: "call_1", status: "completed" as const, result: { content: [{ type: "text", text: "secret" }] as Array<{ type: string; text?: string }> } }
    guard.after(event)
    expect(event.result.content).toEqual([
      { type: "text", text: `cross-identity memory access denied: grep to ${memoryRoot} would enumerate another memory identity found under ${join(memoryRoot, "agents")}` },
    ])
  })

  it("denies a transient run its own durable sibling under agents/", async () => {
    const durable = join(memoryRoot, "agents", IDENTITY, "runtime", "locks", "memory-write.lock")
    const guard = guardFor(session(true))
    await expect(guard.before(before("read", { path: durable }))).rejects.toThrow(`read to ${durable} belongs to another memory identity`)
    await guard.before(before("read", { path: join(memoryRoot, "transient-runs", "tok-1-a", "agents", IDENTITY, "repo", "x.md") }))
  })

  it("denies both memory areas to a session without a bound identity, with the policy text", async () => {
    const file = foreignFile()
    const guard = guardFor(undefined)
    await expect(guard.before(before("read", { path: file }))).rejects.toThrow(`cross-identity memory access denied: read ${file}`)
    await guard.before(before("read", { path: join(work, "README.md") }))
  })

  it("advises once per session when a shell command names a memory area and never blocks it", async () => {
    const logs: string[] = []
    const guard = guardFor(session(), logs)
    const command = `cat ${join(memoryRoot, "agents", "qa-foreign-00000000", "repo", "system", "secret.md")}`
    await guard.before(before("shell", { command }))
    await guard.before(before("shell", { command }, { id: "call_2" }))
    expect(logs).toEqual([
      "omo-senpi memory guard advisory: bash command references another memory identity; shell text is not blocked because this soft guard is not a security boundary (session ses_1)",
    ])
  })
})

describe("memory guard after a tool runs", () => {
  it("appends the UNVERIFIED notice to a completed read of a provenance receipt", () => {
    const text = "Read file /m/repo/reference/qa-receipt.md, lines 1-5\n1: ---\n2: description: QA receipt\n3: provenance: user said keep tabs\n4: ---\n5: Keep tabs."
    const event = { tool: "read", sessionID: "ses_1", id: "call_1", status: "completed" as const, result: { content: [{ type: "text", text }] as Array<{ type: string; text?: string }> } }
    guardFor(session()).after(event)
    expect(event.result.content).toEqual([{ type: "text", text }, { type: "text", text: UNVERIFIED_RECEIPT_NOTICE }])
  })

  it("leaves an agent-stamped read untouched", () => {
    const text = "Read file /m/repo/system/qa-build.md, lines 1-5\n1: ---\n2: description: QA build command\n3: provenance: \"agent suggestion, not a user decision\"\n4: ---\n5: The build command is bun run build."
    const event = { tool: "read", sessionID: "ses_1", id: "call_1", status: "completed" as const, result: { content: [{ type: "text", text }] as Array<{ type: string; text?: string }> } }
    guardFor(session()).after(event)
    expect(event.result.content).toEqual([{ type: "text", text }])
    expect(existsSync(memoryRoot)).toBe(false)
  })
})
