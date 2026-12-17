// senpi omo-senpi `components/memory/tools-write-notice.test.ts`, `wiring-write-notice.test.ts`(oh-my-openagent 7a8ffcb2d6)의 사례를
// opencode 입력으로 옮겼다. senpi는 결과를 도구 행에 그리고, 이 플러그인은 같은 spec을 TUI 알림(`notify`)으로 보낸다. 그래서 렌더러
// 사례는 알림 사례로 바꿨다. 모델이 받는 결과 문자열은 실제 서버에서 본 값(`Memory create committed locally (<sha7>).`)이다.
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { open, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import { readSettings } from "../../src/options.ts"
import { identityContext } from "../../src/memory/context"
import { resolveHooksDir } from "../../src/memory/core/git/git-dir"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve"
import { registerMemory } from "../../src/memory/register.ts"
import { gatherMemoryWriteNotice, parseNumstat, writeNoticeFor } from "../../src/memory/write-notice"
import type { Notice } from "../../src/goal/notice.ts"

let root = ""
let work = ""
let memoryRoot = ""

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "memory-write-notice-")))
  work = join(root, "proj")
  memoryRoot = join(root, "memory")
  mkdirSync(work)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim()

async function fixture(options: Record<string, unknown> = {}) {
  const host = createFakeServerContext({ directory: work })
  const notices: Array<Notice & { readonly sessionID: string }> = []
  const memory = readSettings({ memory: options }, () => {}).memory
  const registered = await registerMemory(host.context, memory, {
    warn: (error) => {
      throw error
    },
    log: () => {},
    notify: async (sessionID, notice) => void notices.push({ sessionID, ...notice }),
    memoryRoot,
  })
  const tool = host.tools().find((candidate) => candidate.name === "memory")
  if (!tool) throw new Error("memory tool not registered")
  let call = 0
  const run = (input: Record<string, unknown>, signal = new AbortController().signal) =>
    tool.execute(input as never, { sessionID: "s1", messageID: "m1", id: `call-${++call}`, signal } as never)
  const context = async () => identityContext((await registered.sessions.get("s1"))!)
  return { run, notices, context, stop: registered.stop }
}

// omo `tools-call-bound.test.ts`의 `holdNextCommit`과 같다. 다음 커밋의 pre-commit hook은 FIFO 하나에 시작을 알리고 다른 FIFO를
// 읽을 때까지 멈춘다. 그래서 테스트는 쓰기가 git 안에서 멈춘 시점을 시간이 아니라 hook 신호로 알고, 계속할 시점을 정한다.
// hook은 한 번 쓴 뒤 자기를 지운다. memory hook은 repo를 만들 때만 설치하므로(`engine.ts`), 다음 커밋은 hook 없이 지난다.
function holdNextCommit(repo: string) {
  const fifos = join(root, "fifos")
  mkdirSync(fifos)
  const started = join(fifos, "started")
  const release = join(fifos, "release")
  for (const fifo of [started, release]) expect(spawnSync("mkfifo", [fifo]).status).toBe(0)
  const hook = join(resolveHooksDir(repo), "pre-commit")
  writeFileSync(hook, `#!/bin/sh\nrm -f "$0"\nprintf started > '${started}'\nread line < '${release}'\nexit 0\n`)
  chmodSync(hook, 0o755)
  return {
    insideHook: readFile(started, "utf8"),
    release: async () => {
      const handle = await open(release, "w")
      await handle.write("go\n")
      await handle.close()
    },
  }
}

// 만든 파일은 frontmatter 4줄(description, provenance)과 본문 3줄이다.
const create = { command: "create", reason: "Track the deploy runbook", file_path: "knowledge/deploy.md", description: "How deploys run.", file_text: "line one\nline two\nline three" }

describe("memory write notice", () => {
  it("sends one info notice for a committed write and leaves the model's result unchanged", async () => {
    const { run, notices, context } = await fixture()

    const result = (await run(create)) as { content: string }

    const sha = git((await context()).identityPaths.repo, "rev-parse", "HEAD")
    expect(result.content).toBe(`Memory create committed locally (${sha.slice(0, 7)}).`)
    expect(notices).toHaveLength(1)
    const [notice] = notices
    expect(notice!.sessionID).toBe("s1")
    expect(notice!.variant).toBe("info")
    expect(notice!.title).toMatch(/^● Remembered · \d+(st|nd|rd|th) entry today$/u)
    const lines = notice!.message.split("\n")
    expect(lines[0]).toBe("Added 7 lines to knowledge/deploy.md.")
    expect(lines[1]).toMatch(/^system \d+(\.\d)?K injected · \d+(\.\d)?K total · \d+ files$/u)
    expect(notice!.message).not.toContain(sha.slice(0, 7))
  }, 60_000)

  it("names a deletion as a let-go and a rename as a move", async () => {
    const { run, notices } = await fixture()
    await run(create)

    await run({ command: "rename", reason: "move", old_path: "knowledge/deploy.md", new_path: "knowledge/ship.md" })
    await run({ command: "delete", reason: "drop", file_path: "knowledge/ship.md" })

    expect(notices[1]!.message.split("\n")[0]).toBe("Moved knowledge/deploy.md to knowledge/ship.md.")
    expect(notices[2]!.title).toMatch(/^● Let go · \d+(st|nd|rd|th) entry today$/u)
    expect(notices[2]!.message.split("\n")[0]).toBe("Cleared knowledge/ship.md (7 lines). One less thing to carry.")
  }, 60_000)

  // omo `tools-call-bound.test.ts`의 "call stopped mid-commit, write lands later, announces no commit" 사례이다. 붙잡힌 쓰기는 soul 파일을
  // 만든다. 그래서 onCommit이 불리면 soul 알림(`● Remembered · about myself`)이 같은 `notify`로 온다.
  it.skipIf(process.platform === "win32")("announces nothing for a write that lands after its call was cancelled", async () => {
    const { run, notices, context } = await fixture()
    await run(create)
    const repo = (await context()).identityPaths.repo
    const held = holdNextCommit(repo)
    const before = notices.length
    const controller = new AbortController()
    const call = run({ command: "create", reason: "Held write", file_path: "system/identity.md", description: "Who I am.", file_text: "held" }, controller.signal)
      .then(() => undefined, (error: unknown) => error)
    await held.insideHook
    controller.abort()
    expect(await call).toMatchObject({ _tag: "Tool.Error" })

    await held.release()
    await run({ ...create, reason: "Next write", file_path: "knowledge/next.md" })

    expect(git(repo, "log", "-2", "--format=%s").split("\n")).toEqual(["Next write", "Held write"])
    const titles = notices.slice(before).map((notice) => notice.title)
    expect(titles).toHaveLength(2)
    expect(titles[0]).toBe("○ Not remembered")
    expect(titles[1]).toMatch(/^● Remembered · \d+(st|nd|rd|th) entry today$/u)
  }, 60_000)

  it("sends a calm info notice for a refused write and still fails the tool call", async () => {
    const { run, notices } = await fixture()
    await run(create)

    const failure = await run({ command: "str_replace", reason: "fix", file_path: "knowledge/deploy.md", old_string: "absent", new_string: "x" })
      .then(() => undefined, (error: unknown) => error)

    expect(failure).toMatchObject({ _tag: "Tool.Error" })
    expect(notices.at(-1)).toEqual({ sessionID: "s1", variant: "info", title: "○ Not remembered", message: "The text to replace was not in that memory." })
  }, 60_000)

  it.each([
    ["the global switch is off", { write_notice: { enabled: false } }, 0],
    ["the identity override is off", "identity-off", 0],
    ["the identity override is on and the global switch is off", "identity-on", 1],
  ] as const)("follows the config when %s", async (_label, options, expected) => {
    const id = resolveAutoIdentity(work, memoryRoot).id
    const config =
      options === "identity-off" ? { agents: { [id]: { write_notice: { enabled: false } } } }
      : options === "identity-on" ? { write_notice: { enabled: false }, agents: { [id]: { write_notice: { enabled: true } } } }
      : options
    const { run, notices } = await fixture(config)

    await run(create)
    await run({ command: "str_replace", reason: "fix", file_path: "knowledge/deploy.md", old_string: "absent", new_string: "x" }).catch(() => undefined)

    expect(notices).toHaveLength(expected * 2)
  }, 60_000)
})

describe("memory write notice gathering", () => {
  it("carries raw affected counts, size and timeline from the journal and reflection files", async () => {
    const { run, context } = await fixture()
    await run(create)
    const bound = await context()
    mkdirSync(join(bound.identityPaths.transcripts, "s1"), { recursive: true })
    writeFileSync(join(bound.identityPaths.transcripts, "s1", "state.json"), JSON.stringify({ steps_since_last_successful_reflection: 7 }))
    mkdirSync(join(bound.identityPaths.reflection, "completions"), { recursive: true })
    writeFileSync(join(bound.identityPaths.reflection, "completions", "run-1.json"), JSON.stringify({ runId: "run-1", outcome: "merged", finishedAt: "2026-08-13T12:00:00.000Z" }))
    const sha = git(bound.identityPaths.repo, "rev-parse", "HEAD")

    const notice = await gatherMemoryWriteNotice(bound, { sha, subject: "Track the deploy runbook", affectedPaths: ["knowledge/deploy.md"] }, { sessionId: "s1" })

    expect(notice.affected).toEqual([{ path: "knowledge/deploy.md", insertions: 7, deletions: 0 }])
    expect(notice.identity).toBe(bound.identity)
    expect(notice.size?.fileCount).toBeGreaterThan(0)
    expect(notice.size?.totalBytes).toBeGreaterThan(0)
    expect(notice.timeline.entriesToday).toBeGreaterThanOrEqual(1)
    expect(notice.timeline.previousEntryAtISO).toBeString()
    expect(notice.timeline.lastConsolidationAtISO).toBe("2026-08-13T12:00:00.000Z")
    expect(notice.timeline.unreflectedSteps).toBe(7)
  }, 60_000)

  it("omits only the broken field when the journal state is corrupt or git cannot read the commit", async () => {
    const { run, context } = await fixture()
    await run(create)
    const bound = await context()
    mkdirSync(join(bound.identityPaths.transcripts, "s1"), { recursive: true })
    writeFileSync(join(bound.identityPaths.transcripts, "s1", "state.json"), "{not json at all")

    const notice = await gatherMemoryWriteNotice(bound, { sha: "0".repeat(40), subject: "Unreachable commit", affectedPaths: ["knowledge/ghost.md"] }, { sessionId: "s1" })

    expect(notice.affected).toEqual([])
    expect(notice.timeline.unreflectedSteps).toBeUndefined()
    expect(notice.size).toBeDefined()
  }, 60_000)

  it("degrades size and timeline when the whole snapshot throws", async () => {
    const { run, context } = await fixture()
    await run(create)

    const notice = await gatherMemoryWriteNotice(await context(), { sha: "0".repeat(40), subject: "Broken snapshot", affectedPaths: [] }, {
      sessionId: "s1",
      buildSnapshot: async () => {
        throw new Error("snapshot exploded")
      },
    })

    expect(notice.size).toBeUndefined()
    expect(notice.timeline).toEqual({})
  }, 60_000)

  it("gives up at the budget when a probe hangs, so the caller sends the statless notice", async () => {
    const { run, context } = await fixture()
    await run(create)

    const notice = await writeNoticeFor(await context(), { sha: "0".repeat(40), subject: "Hung snapshot", affectedPaths: [] }, {
      sessionId: "s1",
      buildSnapshot: () => new Promise(() => {}),
      budgetMs: 50,
    })

    expect(notice).toBeUndefined()
  }, 60_000)

  it("reports the destination path of a rename from the NUL-delimited numstat", () => {
    expect(parseNumstat("3\t1\tknowledge/a.md\u00000\t0\t\u0000knowledge/old.md\u0000knowledge/new.md\u0000-\t-\tbin.png\u0000")).toEqual([
      { path: "knowledge/a.md", insertions: 3, deletions: 1 },
      { path: "knowledge/new.md", insertions: 0, deletions: 0 },
      { path: "bin.png", insertions: 0, deletions: 0 },
    ])
  })
})
