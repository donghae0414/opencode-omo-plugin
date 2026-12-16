// omo 원본 omo-senpi `components/memory/project-memory-nudge.test.ts`(oh-my-openagent 12aa4f6e90)를 옮겼다.
// 바꾼 점: senpi `tool_result`·`session_compact`·`session_shutdown` 대신 scope의 `after`(opencode `execute.after`), `compacted`(성공한
// 압축), `forget`(세션 삭제·서버 중지)을 부른다. identity는 `OMO_MEMORY_HOME` 대신 memory 루트 인자로 정한다. 실패한 결과는 opencode에서
// `status: "error"`이다(senpi `isError`). 끝의 Code Mode 사례 다섯 개는 오너 결정 Q2·Q3의 사례이다.
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, realpathSync } from "node:fs"
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { identityContext, type MemoryIdentityContext } from "../../src/memory/context"
import type { ProjectScopeFs } from "../../src/memory/core/identity/project-scope"
import { resolveMemoryIdentity } from "../../src/memory/core/identity/resolve"
import { isGrantedProjectMemoryRead } from "../../src/memory/project-memory-grants.ts"
import {
  PROJECT_MEMORY_NUDGE_MAX_NOTES,
  createProjectMemoryScope,
  type ProjectMemoryScope,
  type ProjectMemorySwitches,
  type ProjectMemoryToolEvent,
} from "../../src/memory/project-memory-nudge"
import { createSharedRecallCorpusCache } from "../../src/memory/recall-wiring"
import { rmSyncEfaultTolerant } from "./teardown.test-support"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0))
    rmSyncEfaultTolerant(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

function git(cwd: string, ...args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`)
}

function commitNotes(repo: string, notes: Record<string, string>): void {
  mkdirSync(repo, { recursive: true })
  git(repo, "init", "-q")
  // A synchronous commit can still launch detached maintenance that races root teardown.
  git(repo, "config", "maintenance.auto", "false")
  git(repo, "config", "gc.auto", "0")
  for (const [path, description] of Object.entries(notes)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), `---\ndescription: ${description}\n---\nbody of ${path}\n`)
  }
  git(repo, "add", "-A")
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "seed")
}

interface World {
  readonly scope: ProjectMemoryScope
  readonly own: MemoryIdentityContext
  readonly workspace: string
  readonly child: string
  readonly other: string
  readonly childRepo: string
  readonly switches: { current: ProjectMemorySwitches }
  readonly switchReads: () => number
}

function world(
  childNotes: Record<string, string> = { "reference/deploy.md": "how the child deploys" },
  fs?: ProjectScopeFs,
  corpusCache = createSharedRecallCorpusCache(undefined),
): World {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "project-memory-nudge-")))
  roots.push(root)
  const workspace = join(root, "workspace")
  const child = join(workspace, "child")
  const other = join(workspace, "other")
  for (const dir of [child, other]) mkdirSync(dir, { recursive: true })
  const memoryRoot = join(root, "memory")
  const childRepo = resolveMemoryIdentity("auto", child, memoryRoot).paths.repo
  commitNotes(childRepo, childNotes)
  commitNotes(resolveMemoryIdentity("auto", other, memoryRoot).paths.repo, { "notes/other.md": "the other project" })
  const ownIdentity = resolveMemoryIdentity("auto", workspace, memoryRoot)
  const own = identityContext({
    identity: ownIdentity.id, paths: ownIdentity.paths, durableRoot: ownIdentity.paths.root,
    projectScope: { memoryRoot, autoIdentity: "path" },
  })
  const switches = { current: { nudge: true, recall: true } }
  let switchReads = 0
  const scope = createProjectMemoryScope({
    resolveContext: () => own,
    switches: () => {
      switchReads += 1
      return switches.current
    },
    cwd: workspace,
    corpusCache,
    ...(fs === undefined ? {} : { fs }),
  })
  return { scope, own, workspace, child, other, childRepo, switches, switchReads: () => switchReads }
}

function countingFs(): { readonly fs: ProjectScopeFs; readonly calls: () => number } {
  let calls = 0
  const counted =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      calls += 1
      return call(...args)
    }
  return {
    fs: {
      realpath: counted((path: string) => realpath(path)),
      lstat: counted((path: string) => lstat(path)),
      stat: counted((path: string) => stat(path)),
      readFile: counted((path: string, encoding: "utf8") => readFile(path, encoding)),
      readdir: counted((path: string) => readdir(path)),
    },
    calls: () => calls,
  }
}

const SESSION = "session-1"

function holdCorpusReads(cache: ReturnType<typeof createSharedRecallCorpusCache>, failFirst = false) {
  const firstEntered = Promise.withResolvers<void>()
  const nextEntered = Promise.withResolvers<void>()
  const thirdEntered = Promise.withResolvers<void>()
  const firstRelease = Promise.withResolvers<void>()
  const nextRelease = Promise.withResolvers<void>()
  const load = cache.load.bind(cache)
  let calls = 0
  const spy = spyOn(cache, "load").mockImplementation(async (repo) => {
    const first = ++calls === 1
    if (calls === 3) thirdEntered.resolve()
    const entered = first ? firstEntered : nextEntered
    entered.resolve()
    await (first ? firstRelease : nextRelease).promise
    if (first && failFirst) throw new Error("project notes temporarily unavailable")
    return await load(repo)
  })
  return {
    spy,
    firstEntered: firstEntered.promise,
    nextEntered: nextEntered.promise,
    thirdEntered: thirdEntered.promise,
    releaseFirst: () => firstRelease.resolve(),
    releaseNext: () => nextRelease.resolve(),
    release: () => {
      firstRelease.resolve()
      nextRelease.resolve()
    },
  }
}

const MESSAGE = "msg_1"

// opencode `execute.after`의 완료된 결과이다(모양은 `guard.test.ts` 머리의 실측 기록 E40과 같다). 붙은 블록의 텍스트를 돌려준다.
// Code Mode 안쪽 호출은 바깥 `execute`와 같은 `messageID`를 가진다(opencode `core/src/tool.ts`의 `hookEvent`). 바깥 `execute`의 완료된
// 결과는 `metadata.toolCalls`에 안쪽 호출마다 `{ tool, status, input }`을 가진다(opencode `core/src/codemode/tool.ts`, E64 프로브 기록).
async function readResult(
  w: World,
  path: string,
  toolName = "read",
  codemode = false,
  call: { readonly messageID?: string; readonly inner?: readonly string[] } = {},
): Promise<string> {
  const original = [{ type: "text", text: "file body" }]
  const metadata = call.inner === undefined ? {} : { metadata: { toolCalls: call.inner.map((inner) => ({ tool: "read", status: "completed", input: { path: inner } })) } }
  const event: ProjectMemoryToolEvent = {
    tool: toolName, codemode, sessionID: SESSION, messageID: call.messageID ?? MESSAGE, input: { path }, status: "completed", result: { content: original, ...metadata },
  }
  await w.scope.after(event)
  const content = event.status === "completed" ? event.result.content : undefined
  return Array.isArray(content) ? content.slice(original.length).map((block) => block.text ?? "").join("\n") : ""
}

describe("project memory nudge (#10044)", () => {
  test("#given a fixture repo #when a commit finishes #then no automatic git maintenance child can outlive teardown", () => {
    const w = world()
    const trace = join(dirname(w.workspace), "git-trace.jsonl")

    const result = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--allow-empty",
        "-q",
        "-m",
        "trace maintenance",
      ],
      { cwd: w.childRepo, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_TRACE2_EVENT: trace } },
    )

    expect(result.exitCode).toBe(0)
    const events = readFileSync(trace, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { event: string; argv?: string[] })
    expect(events.some((event) => event.event === "exit")).toBe(true)
    expect(
      events.filter(
        (event) => event.event === "child_start" && event.argv?.some((arg) => arg === "maintenance" || arg === "gc"),
      ),
    ).toEqual([])
  })

  test("#given a child project with memory #when the session first reads a file there #then one nudge lists its notes with a call to consult them", async () => {
    // given
    const w = world()

    // when
    const nudge = await readResult(w, join(w.child, "src", "index.ts"))

    // then
    expect(nudge).toContain(w.child)
    expect(nudge).toContain("reference/deploy.md")
    expect(nudge).toContain(w.childRepo)
    expect(nudge).not.toContain("body of reference/deploy.md")
  })

  test("#given a nudge was shown #when the session touches the same project again #then nothing more is added, while a second project gets its own", async () => {
    // given
    const w = world()
    await readResult(w, join(w.child, "a.ts"))

    // when
    const again = await readResult(w, join(w.child, "b.ts"), "edit")
    const second = await readResult(w, join(w.other, "c.ts"), "write")

    // then
    expect(again).toBe("")
    expect(second).toContain(w.other)
  })

  test("#given a project corpus read is pending #when another tool result touches it #then only the reserved read appends a nudge", async () => {
    const cache = createSharedRecallCorpusCache(undefined)
    const w = world(undefined, undefined, cache)
    const held = holdCorpusReads(cache)
    const first = readResult(w, join(w.child, "a.ts"))
    await held.firstEntered
    const second = readResult(w, join(w.child, "b.ts"), "edit")
    try {
      await Promise.race([second, held.nextEntered])
      held.release()
      const nudges = await Promise.all([first, second])
      expect(nudges[0]).toContain("reference/deploy.md")
      expect(nudges[1]).toBe("")
      expect(held.spy).toHaveBeenCalledTimes(1)
    } finally {
      held.release()
      await Promise.allSettled([first, second])
      held.spy.mockRestore()
    }
  })

  test("#given a project corpus read fails #when another touch retries #then the failed reservation does not suppress its nudge", async () => {
    const cache = createSharedRecallCorpusCache(undefined)
    const w = world(undefined, undefined, cache)
    const held = holdCorpusReads(cache, true)
    const first = readResult(w, join(w.child, "a.ts"))
    try {
      await held.firstEntered
      held.release()
      expect(await first).toBe("")
      expect(await readResult(w, join(w.child, "b.ts"))).toContain("reference/deploy.md")
      expect(held.spy).toHaveBeenCalledTimes(2)
    } finally {
      held.release()
      await first
      held.spy.mockRestore()
    }
  })

  test.each([{ failFirst: false }, { failFirst: true }])(
    "#given a corpus read crosses compaction (fails=$failFirst) #when a new reservation starts #then the old completion neither nudges nor removes it",
    async ({ failFirst }) => {
      const cache = createSharedRecallCorpusCache(undefined)
      const w = world(undefined, undefined, cache)
      const held = holdCorpusReads(cache, failFirst)
      const first = readResult(w, join(w.child, "a.ts"))
      await held.firstEntered
      w.scope.compacted(SESSION)
      const second = readResult(w, join(w.child, "b.ts"))
      try {
        await held.nextEntered
        held.releaseFirst()
        expect(await first).toBe("")
        const third = readResult(w, join(w.child, "c.ts"))
        const thirdResult = await Promise.race([third, held.thirdEntered.then(() => undefined)])
        held.releaseNext()
        await third
        expect(thirdResult).toBe("")
        expect(held.spy).toHaveBeenCalledTimes(2)
        expect(await second).toContain("reference/deploy.md")
      } finally {
        held.release()
        await Promise.allSettled([first, second])
        held.spy.mockRestore()
      }
    },
  )

  test("#given a project corpus read is pending #when its session shuts down #then completion leaves the tool result unchanged", async () => {
    const cache = createSharedRecallCorpusCache(undefined)
    const w = world(undefined, undefined, cache)
    const held = holdCorpusReads(cache)
    const first = readResult(w, join(w.child, "a.ts"))
    try {
      await held.firstEntered
      w.scope.forget(SESSION, w.own)
      held.release()
      expect(await first).toBe("")
      expect(isGrantedProjectMemoryRead(w.own, join(w.childRepo, "reference", "deploy.md"))).toBe(false)
    } finally {
      held.release()
      await first
      held.spy.mockRestore()
    }
  })

  test("#given more notes than the cap #when nudged #then the list stops at the cap with a count of the rest", async () => {
    // given
    const notes = Object.fromEntries(
      Array.from({ length: PROJECT_MEMORY_NUDGE_MAX_NOTES + 4 }, (_, i) => [
        `n/${String(i).padStart(2, "0")}.md`,
        `note ${i}`,
      ]),
    )
    const w = world(notes)

    // when
    const nudge = await readResult(w, join(w.child, "x.ts"))

    // then
    expect(nudge.split("\n").filter((line) => line.startsWith("- n/"))).toHaveLength(PROJECT_MEMORY_NUDGE_MAX_NOTES)
    expect(nudge).not.toContain(`n/${String(PROJECT_MEMORY_NUDGE_MAX_NOTES).padStart(2, "0")}.md`)
  })

  test("#given a file in the session's own project or outside any project with memory #when read #then the result is unchanged", async () => {
    // given
    const w = world()

    // when / then
    expect(await readResult(w, join(w.workspace, "README.md"))).toBe("")
    expect(await readResult(w, join(tmpdir(), "elsewhere.ts"))).toBe("")
  })

  test("#given the nudge switch is off #when a child file is read #then the result is unchanged but the project is still granted for recall", async () => {
    // given
    const w = world()
    w.switches.current = { nudge: false, recall: true }

    // when
    const nudge = await readResult(w, join(w.child, "x.ts"))

    // then
    expect(nudge).toBe("")
    expect(isGrantedProjectMemoryRead(w.own, join(w.childRepo, "reference", "deploy.md"))).toBe(true)
  })

  test("#given both switches are off #when a child file is read #then nothing is added and nothing is granted", async () => {
    // given
    const w = world()
    w.switches.current = { nudge: false, recall: false }

    // when
    const nudge = await readResult(w, join(w.child, "x.ts"))

    // then
    expect(nudge).toBe("")
    expect(isGrantedProjectMemoryRead(w.own, join(w.childRepo, "reference", "deploy.md"))).toBe(false)
  })

  test("#given a nudge was shown #when the session compacts #then the next touch nudges again", async () => {
    // given
    const w = world()
    await readResult(w, join(w.child, "a.ts"))

    // when
    w.scope.compacted(SESSION)

    // then
    expect(await readResult(w, join(w.child, "b.ts"))).toContain(w.child)
  })

  test("#given a session that shuts down #when it had read a child project #then that project's notes are no longer readable", async () => {
    // given
    const w = world()
    await readResult(w, join(w.child, "x.ts"))
    expect(isGrantedProjectMemoryRead(w.own, join(w.childRepo, "reference", "deploy.md"))).toBe(true)

    // when
    w.scope.forget(SESSION, w.own)

    // then
    expect(isGrantedProjectMemoryRead(w.own, join(w.childRepo, "reference", "deploy.md"))).toBe(false)
  })

  test("#given a session that touched a child project #when it touches files in the same directory again #then neither configuration nor the filesystem is read again", async () => {
    // given
    const counter = countingFs()
    const w = world(undefined, counter.fs)
    await readResult(w, join(w.child, "src", "a.ts"))
    const fsCallsAfterFirst = counter.calls()

    // when
    await readResult(w, join(w.child, "src", "b.ts"), "edit")
    await readResult(w, join(w.child, "src", "c.ts"), "write")

    // then
    expect(fsCallsAfterFirst).toBeGreaterThan(0)
    expect(counter.calls()).toBe(fsCallsAfterFirst)
    expect(w.switchReads()).toBe(1)
    expect(isGrantedProjectMemoryRead(w.own, join(w.childRepo, "reference", "deploy.md"))).toBe(true)
  })

  test("#given the tool-result path modules #when their sources are read #then none calls a synchronous filesystem API", () => {
    // given - architecture contract (#10044 review): the per-tool tool_result handler never blocks the event loop on fs.
    const sources = [
      join(import.meta.dir, "../../src/memory/project-memory-nudge.ts"),
      join(import.meta.dir, "../../src/memory/core/identity/project-scope.ts"),
      join(import.meta.dir, "../../src/memory/core/identity/project-scope-fs.ts"),
    ]

    // when
    const syncCalls = sources.flatMap((source) => readFileSync(source, "utf8").match(/\b\w+Sync\b/g) ?? [])

    // then
    expect(syncCalls).toEqual([])
  })

  test("#given a failed read #when it targets a child file #then nothing is added", async () => {
    // given
    const w = world()

    // when
    await w.scope.after({ tool: "read", codemode: false, sessionID: SESSION, messageID: MESSAGE, input: { path: join(w.child, "x.ts") }, status: "error" })

    // then
    expect(isGrantedProjectMemoryRead(w.own, join(w.childRepo, "reference", "deploy.md"))).toBe(false)
    expect(w.scope.touchedMostRecentFirst(SESSION)).toEqual([])
  })

  test("#given a Code Mode read in a child project #when it completes #then the project is granted and touched but the script's result gets no nudge", async () => {
    // given - owner decision Q2: an inner call's result goes to the script, never to the model.
    const w = world()

    // when
    const inner = await readResult(w, join(w.child, "a.ts"), "read", true)

    // then
    expect(inner).toBe("")
    expect(isGrantedProjectMemoryRead(w.own, join(w.childRepo, "reference", "deploy.md"))).toBe(true)
    expect(w.scope.touchedMostRecentFirst(SESSION).map((project) => project.projectDir)).toEqual([w.child])
  })

  test("#given a Code Mode read in a child project #when its enclosing execute call completes #then the execute result carries the nudge once", async () => {
    // given - full_codemode: read/edit/write run only inside execute, so the model sees the execute result.
    const w = world()
    await readResult(w, join(w.child, "a.ts"), "read", true)

    // when
    const execute = await readResult(w, join(w.workspace, "script.ts"), "execute", false, { inner: [join(w.child, "a.ts")] })
    const next = await readResult(w, join(w.workspace, "README.md"))

    // then
    expect(execute).toContain(`[Project memory: ${w.child}]`)
    expect(next).toBe("")
  })

  test("#given Code Mode reads in two parallel execute calls of one message #when each execute completes #then each result carries only its own inner read's nudge", async () => {
    // given - review 6364695502 minor: the nudge goes to the execute that holds the inner call, not to whichever outer result comes first.
    const w = world()
    await readResult(w, join(w.child, "a.ts"), "read", true)
    await readResult(w, join(w.other, "b.ts"), "read", true)

    // when
    const second = await readResult(w, join(w.workspace, "second.ts"), "execute", false, { inner: [join(w.other, "b.ts")] })
    const first = await readResult(w, join(w.workspace, "first.ts"), "execute", false, { inner: [join(w.child, "a.ts")] })

    // then
    expect(second).toContain(`[Project memory: ${w.other}]`)
    expect(second).not.toContain(`[Project memory: ${w.child}]`)
    expect(first).toContain(`[Project memory: ${w.child}]`)
    expect(first).not.toContain(`[Project memory: ${w.other}]`)
  })

  test("#given a Code Mode read whose execute ended in a tool error #when a later message's outer read touches no project #then it gets no nudge and the project's next touch nudges", async () => {
    // given
    const w = world()
    await readResult(w, join(w.child, "a.ts"), "read", true)
    await w.scope.after({ tool: "execute", codemode: false, sessionID: SESSION, messageID: MESSAGE, input: {}, status: "error" })

    // when
    const unrelated = await readResult(w, join(w.workspace, "README.md"), "read", false, { messageID: "msg_2" })
    await readResult(w, join(w.child, "a.ts"), "read", true, { messageID: "msg_2" })
    const execute = await readResult(w, join(w.workspace, "script.ts"), "execute", false, { messageID: "msg_2", inner: [join(w.child, "a.ts")] })

    // then
    expect(unrelated).toBe("")
    expect(execute).toContain(`[Project memory: ${w.child}]`)
  })

  test("#given an outer read already nudged a project #when a Code Mode read touches it again #then no nudge is deferred to the next outer read", async () => {
    // given
    const w = world()
    await readResult(w, join(w.child, "a.ts"))

    // when
    await readResult(w, join(w.child, "b.ts"), "read", true)

    // then
    expect(await readResult(w, join(w.workspace, "README.md"))).toBe("")
  })

  test("#given a tool result with string content #when a nudge is added #then the original text stays the first block and the nudge is a separate text block", async () => {
    // given - owner decision Q3: the nudge is its own text block of the tool result.
    const w = world()
    const event: ProjectMemoryToolEvent = {
      tool: "read", codemode: false, sessionID: SESSION, messageID: MESSAGE, input: { path: join(w.child, "x.ts") }, status: "completed", result: { content: "file body" },
    }

    // when
    await w.scope.after(event)

    // then
    const content = event.status === "completed" ? event.result.content : undefined
    expect(Array.isArray(content) ? content.length : 0).toBe(2)
    expect(Array.isArray(content) ? content[0] : undefined).toEqual({ type: "text", text: "file body" })
    expect(Array.isArray(content) ? content[1]?.text : "").toContain(`[Project memory: ${w.child}]`)
  })
})
