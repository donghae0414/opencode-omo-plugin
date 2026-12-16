import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, win32 } from "node:path"
import { buildIdentityPaths } from "../../src/memory/core/identity/layout"
import { createMemoryGuard, resolveToolPath, win32DevicePath, windowsPath } from "../../src/memory/guard.ts"
import { isWithin } from "../../src/memory/guard-foreign-roots.ts"
import { UNVERIFIED_RECEIPT_NOTICE } from "../../src/memory/receipt-read-guard.ts"
import type { MemorySession } from "../../src/memory/sessions.ts"
import { resolveIdentityRunPaths } from "../../src/memory/transient-identity.ts"

// 훅 입력은 실제 opencode serve(E40, qa-tool-probe `toolEvents`)에서 기록한 모양이다.
// - execute.before: `{ tool: "read", codemode: false, info: <등록된 도구>, sessionID, id, input: { path: "<절대 경로>" } }`.
//   Code Mode 안의 호출은 `codemode: true`이다.
// - execute.after(완료): `{ ..., status: "completed", result: { content: [{ type: "text", text: "Read file <경로>, lines 1-5\n1: ---..." }] } }`.
// - execute.before에서 던진 호출에는 execute.after가 오지 않는다(막힌 read·patch·grep 뒤에 after 기록이 없음).
// - read의 `output`은 `{ type: "text", offset, content }`이다(opencode `core/src/tool/plugin/read.ts`의 `toOutput`, E40 프로브 기록).
//   Code Mode 스크립트는 `output`을 받는다(`core/src/codemode/tool.ts`의 `resultValue`).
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
  return { identity: IDENTITY, paths: run.paths, durableRoot: run.durableRoot, run, observedVersions: new Map(), observedAliases: new Map(), projectScope: { memoryRoot, autoIdentity: "path" } }
}

function guardFor(bound: MemorySession | undefined, logs: string[] = [], get: () => Promise<MemorySession | undefined> = async () => bound) {
  return createMemoryGuard({ sessions: { get }, directory: work, memoryRoot, home: root, log: (line) => logs.push(line) })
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

  it("reads indented patch headers like the opencode patch parser, which trims each header line", async () => {
    foreignFile()
    const guard = guardFor(session())
    const foreign = (name: string) => join(memoryRoot, "agents", "qa-foreign-00000000", "repo", "system", name)
    const headers = [`  *** Add File: ${foreign("planted.md")}\n+planted`, `\t*** Update File: ${foreign("secret.md")}\n@@\n-secret\n+changed`, ` *** Delete File: ${foreign("secret.md")}`]
    for (const [index, header] of headers.entries()) {
      const target = header.slice(header.indexOf(": ") + 2).split("\n")[0]
      await expect(guard.before(before("patch", { patchText: `*** Begin Patch\n${header}\n*** End Patch` }, { id: `call_${index}` }))).rejects.toThrow(
        `cross-identity memory access denied: patch to ${target} belongs to another memory identity`,
      )
    }
    const own = join(memoryRoot, "agents", IDENTITY, "repo", "system", "note.md")
    await guard.before(before("patch", { patchText: `*** Begin Patch\n  *** Add File: ${own}\n+note\n*** End Patch` }))
    await expect(guardFor(undefined).before(before("patch", { patchText: `*** Begin Patch\n\t*** Add File: ${foreign("planted.md")}\n+planted\n*** End Patch` }))).rejects.toThrow(
      `cross-identity memory access denied: write ${foreign("planted.md")}`,
    )
  })

  // opencode patch 파서는 `\n`으로만 줄을 나누고 줄 끝의 `\r` 하나만 지운다. 그래서 경로 중간의 `\r`, U+2028, U+2029는 경로의
  // 일부이고, `/tmp\r/..`는 lexical resolve에서 없어진다. 파서는 접두사 뒤의 경로를 `trim()`하므로 접두사 뒤의 공백, 탭, `\r`는
  // 경로에 들어가지 않는다. guard가 이 `trim()`을 하지 않으면 경로를 작업 디렉터리 아래의 상대 경로로 보고 허용한다.
  it("reads patch header paths with the opencode parser's line model, so \\r, U+2028, and U+2029 inside a path stay in it", async () => {
    foreignFile()
    const foreign = join(memoryRoot, "agents", "qa-foreign-00000000", "repo", "system", "planted.md")
    const own = join(memoryRoot, "agents", IDENTITY, "repo", "system", "note.md")
    const relativeForeign = `x\r/../../memory/agents/qa-foreign-00000000/repo/system/planted.md`
    const patches = [
      { patch: `*** Add File: ${foreign}\n+planted`, path: foreign },
      ...["\r", "\u2028", "\u2029"].map((mark) => ({ patch: `*** Add File: /tmp${mark}/..${foreign}\n+planted`, path: `/tmp${mark}/..${foreign}` })),
      { patch: `*** Add File: ${relativeForeign}\n+planted`, path: relativeForeign },
      { patch: `*** Update File: ${join(work, "a.md")}\n*** Move to: /tmp\r/..${foreign}\n@@\n-a\n+b`, path: `/tmp\r/..${foreign}` },
      ...["   ", "\t", "\r"].map((space) => ({ patch: `*** Add File: ${space}${foreign}\n+planted`, path: foreign })),
      { patch: `*** Update File: ${join(work, "a.md")}\n*** Move to:  ${foreign}\n@@\n-a\n+b`, path: foreign },
    ]
    for (const [index, { patch, path }] of patches.entries()) {
      const patchText = `*** Begin Patch\n${patch}\n*** End Patch`
      await expect(guardFor(session()).before(before("patch", { patchText }, { id: `call_${index}` }))).rejects.toThrow(
        `cross-identity memory access denied: patch to ${path} belongs to another memory identity`,
      )
      await expect(guardFor(undefined).before(before("patch", { patchText }, { id: `call_${index}` }))).rejects.toThrow(
        `cross-identity memory access denied: write ${foreign}`,
      )
    }
    await guardFor(session()).before(before("patch", { patchText: `*** Begin Patch\n*** Add File: /tmp\r/..${own}\n+note\n*** End Patch` }))
  })

  it("resolves a leading ~ like opencode file tools, so a home-relative read, patch, or ancestor grep is checked", async () => {
    foreignFile()
    const guard = guardFor(session())
    const read = "~/memory/agents/qa-foreign-00000000/repo/system/secret.md"
    await expect(guard.before(before("read", { path: read }))).rejects.toThrow(
      `cross-identity memory access denied: read to ${read} belongs to another memory identity`,
    )
    const added = "~/memory/agents/qa-foreign-00000000/repo/system/planted.md"
    const patchText = `*** Begin Patch\n*** Add File: ${added}\n+planted\n*** End Patch`
    await expect(guard.before(before("patch", { patchText }))).rejects.toThrow(
      `cross-identity memory access denied: patch to ${added} belongs to another memory identity`,
    )
    await expect(guard.before(before("grep", { pattern: "x", path: "~" }))).rejects.toThrow(
      `cross-identity memory access denied: grep to ~ would enumerate another memory identity found under ${join(memoryRoot, "agents")}`,
    )
  })

  it("follows opencode resolvePath for ~ forms and, on win32 only, shell drive paths", () => {
    expect(resolveToolPath(work, "~", root, "linux")).toBe(root)
    expect(resolveToolPath(work, "~/a", root, "linux")).toBe(join(root, "a"))
    expect(resolveToolPath(work, "~\\a", root, "linux")).toBe(join(work, "~\\a"))
    expect(resolveToolPath(work, "~\\a", root, "win32")).toBe(join(root, "a"))
    expect(resolveToolPath(work, "~a", root, "linux")).toBe(join(work, "~a"))
    expect(["/c/Users/x", "/c:/x", "/cygdrive/d/x", "/mnt/e/x", "/c"].map((path) => windowsPath(path, "win32"))).toEqual([
      "C:/Users/x", "C:/x", "D:/x", "E:/x", "C:/",
    ])
    expect(windowsPath("/c/Users/x", "linux")).toBe("/c/Users/x")
  })

  // 순수 경로 규칙이므로 Linux에서도 `path.win32`로 확인한다. 판정은 `classifyTarget`처럼 푼 대상이 영역 안인지이다.
  it("compares win32 device namespace forms as the drive or UNC path they open", () => {
    const agents = "C:\\Users\\x\\.opencode-omo\\memory\\agents"
    const own = `${agents}\\${IDENTITY}`
    const resolved = (raw: string) => win32.resolve("C:\\work", win32DevicePath(raw, "win32"))
    const foreign = [
      "\\\\?\\C:\\Users\\x\\.opencode-omo\\memory\\agents\\qa-foreign\\repo\\a.md",
      "\\\\.\\C:\\Users\\x\\.opencode-omo\\memory\\agents\\qa-foreign\\repo\\a.md",
      "//?/c:/users/x/.opencode-omo/memory/agents/qa-foreign/repo/a.md",
    ]
    for (const raw of foreign) {
      expect(isWithin(agents, resolved(raw), win32)).toBe(true)
      expect(isWithin(own, resolved(raw), win32)).toBe(false)
    }
    expect(isWithin(own, resolved(`\\\\?\\${own}\\repo\\system\\persona.md`), win32)).toBe(true)
    const share = "\\\\server\\share\\memory\\agents"
    expect(isWithin(share, resolved("\\\\?\\UNC\\server\\share\\memory\\agents\\qa-foreign\\repo"), win32)).toBe(true)
    expect(isWithin(share, resolved("\\\\.\\unc\\server\\share\\memory\\agents\\qa-foreign"), win32)).toBe(true)
    expect(win32DevicePath("\\\\?\\C:\\x", "linux")).toBe("\\\\?\\C:\\x")
  })

  // guard의 판정 경로(`targetPath` → `classifyTarget`)가 장치 표기를 바꾸는지 확인한다. Windows에서는 실제 memory 루트 앞에
  // `\\?\`와 `\\.\`를 붙인다. Linux의 `node:path`는 `C:/…`를 상대 경로로 보고 작업 디렉터리에서 푼다. 그래서 Linux에서는 memory
  // 루트를 `<work>/C:/memory`에 두고, 바꾼 `C:/memory/…`가 그 루트로 풀린다. Windows에서 이 방법은 쓸 수 없다(경로 요소 안의 `:`).
  it("normalizes win32 device namespace targets inside the guard decision when the platform is win32", async () => {
    const windows = process.platform === "win32"
    if (!windows) memoryRoot = join(work, "C:", "memory")
    foreignFile()
    const separator = windows ? "\\" : "/"
    const device = (prefix: string, identity: string, file: string) =>
      [windows ? `${prefix}${memoryRoot}` : `${prefix}C:/memory`, "agents", identity, "repo", "system", file].join(separator)
    const guard = createMemoryGuard({ sessions: { get: async () => session() }, directory: work, memoryRoot, home: root, log: () => {}, platform: "win32" })
    for (const raw of [device("\\\\?\\", "qa-foreign-00000000", "secret.md"), device("\\\\.\\", "qa-foreign-00000000", "secret.md")]) {
      await expect(guard.before(before("read", { path: raw }))).rejects.toThrow(
        `cross-identity memory access denied: read to ${raw} belongs to another memory identity`,
      )
    }
    await guard.before(before("read", { path: device("\\\\?\\", IDENTITY, "persona.md") }))
  })

  it("does not bind a memory session for a tool that touches no files", async () => {
    let binds = 0
    const guard = guardFor(session(), [], async () => {
      binds += 1
      return session()
    })
    await guard.before(before("todo", { op: "view" }))
    await guard.before(before("webfetch", { url: "https://example.com" }))
    expect(binds).toBe(0)
    await guard.before(before("read", { path: join(work, "README.md") }))
    expect(binds).toBe(1)
  })

  it("denies both memory areas to a file tool whose session could not be bound, and logs why", async () => {
    const file = foreignFile()
    const logs: string[] = []
    const guard = guardFor(undefined, logs, async () => {
      throw new Error("storage unavailable")
    })
    await expect(guard.before(before("read", { path: file }))).rejects.toThrow(`cross-identity memory access denied: read ${file}`)
    await expect(guard.before(before("read", { path: "~/memory/transient-runs/x" }))).rejects.toThrow(
      `cross-identity memory access denied: read ${join(memoryRoot, "transient-runs", "x")}`,
    )
    await guard.before(before("read", { path: join(work, "README.md") }))
    expect(logs[0]).toBe("omo-senpi memory guard: session ses_1 could not be bound, memory areas are denied: storage unavailable")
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
    const event = {
      tool: "grep", codemode: true, sessionID: "ses_1", id: "call_1", status: "completed" as const,
      result: { content: [{ type: "text", text: "secret" }], output: { matches: ["secret"] }, metadata: { count: 1 } } as { content?: Array<{ type: string; text?: string }>; output?: unknown; metadata?: unknown },
    }
    guard.after(event)
    expect(event.result).toEqual({
      content: [{ type: "text", text: `cross-identity memory access denied: grep to ${memoryRoot} would enumerate another memory identity found under ${join(memoryRoot, "agents")}` }],
    })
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
  const receiptText = "Read file /m/repo/reference/qa-receipt.md, lines 1-5\n1: ---\n2: description: QA receipt\n3: provenance: user said keep tabs\n4: ---\n5: Keep tabs."
  const receiptOutput = { type: "text", offset: 1, content: "---\ndescription: QA receipt\nprovenance: user said keep tabs\n---\nKeep tabs.\n" }
  const receiptRead = (codemode: boolean) => ({
    tool: "read", codemode, sessionID: "ses_1", id: "call_1", status: "completed" as const,
    result: { content: [{ type: "text", text: receiptText }], output: receiptOutput } as { content?: Array<{ type: string; text?: string }>; output?: unknown },
  })

  it("appends the UNVERIFIED notice to a completed read of a provenance receipt", () => {
    const event = receiptRead(false)
    guardFor(session()).after(event)
    expect(event.result.content).toEqual([{ type: "text", text: receiptText }, { type: "text", text: UNVERIFIED_RECEIPT_NOTICE }])
    expect(event.result.output).toEqual(receiptOutput)
  })

  it("also puts the notice in the output a Code Mode script receives, keeping the read output shape", () => {
    const event = receiptRead(true)
    guardFor(session()).after(event)
    expect(event.result.content).toEqual([{ type: "text", text: receiptText }, { type: "text", text: UNVERIFIED_RECEIPT_NOTICE }])
    expect(event.result.output).toEqual({ ...receiptOutput, content: `${receiptOutput.content}\n\n${UNVERIFIED_RECEIPT_NOTICE}` })
  })

  it("leaves an agent-stamped read untouched", () => {
    const text = "Read file /m/repo/system/qa-build.md, lines 1-5\n1: ---\n2: description: QA build command\n3: provenance: \"agent suggestion, not a user decision\"\n4: ---\n5: The build command is bun run build."
    const event = { tool: "read", codemode: false, sessionID: "ses_1", id: "call_1", status: "completed" as const, result: { content: [{ type: "text", text }] as Array<{ type: string; text?: string }> } }
    guardFor(session()).after(event)
    expect(event.result.content).toEqual([{ type: "text", text }])
    expect(existsSync(memoryRoot)).toBe(false)
  })
})
